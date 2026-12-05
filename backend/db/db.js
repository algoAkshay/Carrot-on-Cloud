import { randomUUID } from "node:crypto";

import pool from "./mysql.js";
import getDateForContest, { getContestDataWithMetadata } from "../cal.js";
import redis, { isRedisAvailable } from "./redis.js";

const RELEASE_LOCK_SCRIPT = `
    if redis.call("GET", KEYS[1]) == ARGV[1] then
        return redis.call("DEL", KEYS[1])
    else
        return 0
    end
`;

async function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export async function pushContestData(contestId) {
    await pool.execute(
        `
            INSERT INTO contests (contest_id, status, last_attempt_at)
            VALUES (?, 'computing', NOW())
            ON DUPLICATE KEY UPDATE
                status          = 'computing',
                last_attempt_at = NOW()
        `,
        [contestId]
    );

    try {
        const { contestData, contest } =
            await getContestDataWithMetadata(contestId);

        const contestIsFinished =
            contest?.phase === "FINISHED";

        const sql = `
            INSERT INTO contest_results
                (contest_id, handle, performance, delta, rating, is_final)
            VALUES ?
            ON DUPLICATE KEY UPDATE
                performance = VALUES(performance),
                delta       = VALUES(delta),
                rating      = VALUES(rating),
                is_final    = 0
        `;

        const batchSize = 1000;
        const sleepTime = 100;
        let batchNumber = 0;

        for (
            let i = 0;
            i < contestData.length;
            i += batchSize
        ) {
            batchNumber++;

            const batch = contestData
                .slice(
                    i,
                    Math.min(
                        contestData.length,
                        i + batchSize
                    )
                )
                .map(user => [
                    contestId,
                    user.handle,
                    user.performance,
                    user.delta,
                    user.rating,
                    0
                ]);

            try {
                console.log(
                    `Inserting batch ${batchNumber}...`
                );

                await pool.query(
                    sql,
                    [batch]
                );
            } catch (error) {
                console.log(error);

                console.log(
                    `Error inserting batch ${batchNumber}`
                );

                throw error;
            }

            await sleep(sleepTime);
        }

        // Mark the contest final only after all batches were inserted successfully.
        if (contestIsFinished) {
            await pool.execute(
                `
                    UPDATE contest_results
                    SET is_final = 1
                    WHERE contest_id = ?
                `,
                [contestId]
            );
        }

        await pool.execute(
            `
                INSERT INTO contests (contest_id, phase, is_final, refreshed_at, status)
                VALUES (?, ?, ?, NOW(), 'idle')
                ON DUPLICATE KEY UPDATE
                    phase        = VALUES(phase),
                    is_final     = VALUES(is_final),
                    refreshed_at = NOW(),
                    status       = 'idle'
            `,
            [
                contestId,
                contest?.phase ?? null,
                contestIsFinished ? 1 : 0
            ]
        );
    } catch (error) {
        try {
            await pool.execute(
                `
                    INSERT INTO contests (contest_id, status)
                    VALUES (?, 'failed')
                    ON DUPLICATE KEY UPDATE
                        status = 'failed'
                `,
                [contestId]
            );
        } catch (statusError) {
            console.error(
                `Failed to update contest ${contestId} status to failed:`,
                statusError.message
            );
        }

        throw error;
    }
}

// Final contests never revert or change, so entries need no invalidation and cannot go stale even across multiple server instances.
const finalContests = new Set();

async function contestNeedsRefresh(contestId) {
    const cacheKey = String(contestId);

    if (finalContests.has(cacheKey)) {
        return {
            needsRefresh: false,
            hasData: true,
            inFailureBackoff: false,
            retryAfterSeconds: 0
        };
    }

    const [rows] =
        await pool.execute(
            `
                SELECT
                    is_final,
                    refreshed_at,
                    status,
                    last_attempt_at,
                    TIMESTAMPDIFF(SECOND, refreshed_at, NOW()) AS age_seconds,
                    TIMESTAMPDIFF(SECOND, last_attempt_at, NOW()) AS attempt_age_seconds
                FROM contests
                WHERE contest_id = ?
            `,
            [contestId]
        );

    // No cached result exists yet.
    if (rows.length === 0) {
        return {
            needsRefresh: true,
            hasData: false,
            inFailureBackoff: false,
            retryAfterSeconds: 0
        };
    }

    const {
        is_final: isFinal,
        refreshed_at: refreshedAt,
        status,
        last_attempt_at: lastAttemptAt,
        age_seconds: ageSeconds,
        attempt_age_seconds: attemptAgeSeconds
    } = rows[0];

    const hasData =
        refreshedAt != null;

    // Once final data is stored, reuse it permanently.
    if (Boolean(isFinal)) {
        if (hasData) {
            finalContests.add(cacheKey);
        }

        return {
            needsRefresh: false,
            hasData,
            inFailureBackoff: false,
            retryAfterSeconds: 0
        };
    }

    if (
        status === "failed"
        && lastAttemptAt != null
        && attemptAgeSeconds != null
        && attemptAgeSeconds < 60
    ) {
        return {
            needsRefresh: false,
            hasData,
            inFailureBackoff: true,
            retryAfterSeconds: Math.max(1, 60 - attemptAgeSeconds)
        };
    }

    if (!hasData || ageSeconds == null) {
        return {
            needsRefresh: true,
            hasData: false,
            inFailureBackoff: false,
            retryAfterSeconds: 0
        };
    }

    const fiveMinutesSeconds =
        5 * 60;

    return {
        needsRefresh: ageSeconds > fiveMinutesSeconds,
        hasData: true,
        inFailureBackoff: false,
        retryAfterSeconds: 0
    };
}

function isDbConnectionError(error) {
    return [
        "ECONNREFUSED",
        "ETIMEDOUT",
        "ENOTFOUND",
        "EHOSTUNREACH",
        "PROTOCOL_CONNECTION_LOST",
        "ECONNRESET",
        "ER_CON_COUNT_ERROR",
        "EPIPE"
    ].includes(error?.code);
}

function filterContestData(
    contestId,
    contestData,
    userList
) {
    const requestedUsers =
        new Set(userList);

    return contestData
        .filter(
            user =>
                requestedUsers.has(
                    user.handle
                )
        )
        .map(user => ({
            contest_id:
                contestId,

            handle:
                user.handle,

            performance:
                user.performance,

            delta:
                user.delta,

            rating:
                user.rating
        }));
}

const inflightWithoutDb = new Map();

async function queryContestResultsWithoutDb(
    contestID,
    userList
) {
    const key = String(contestID);
    let promise = inflightWithoutDb.get(key);

    if (!promise) {
        promise = getDateForContest(
            contestID
        ).finally(() => {
            inflightWithoutDb.delete(key);
        });
        inflightWithoutDb.set(key, promise);
    }

    const contestData = await promise;

    return filterContestData(
        contestID,
        contestData,
        userList
    );
}

async function tryAcquireContestLock(lockKey) {
    if (!isRedisAvailable()) {
        return {
            status: "unavailable",
            owner: null
        };
    }

    const owner =
        randomUUID();

    try {
        const acquired =
            await redis.set(
                lockKey,
                owner,
                {
                    NX: true,
                    PX: 5 * 60 * 1000
                }
            );

        if (!acquired) {
            return {
                status: "busy",
                owner: null
            };
        }

        return {
            status: "acquired",
            owner
        };
    } catch (error) {
        console.error(
            "Redis lock acquisition failed:",
            error.message
        );

        return {
            status: "unavailable",
            owner: null
        };
    }
}

async function releaseContestLock(
    lockKey,
    owner
) {
    if (
        !owner
        || !isRedisAvailable()
    ) {
        return;
    }

    try {
        await redis.eval(
            RELEASE_LOCK_SCRIPT,
            {
                keys: [lockKey],
                arguments: [owner]
            }
        );
    } catch (error) {
        console.error(
            "Redis lock release failed:",
            error.message
        );
    }
}

const refreshingContests = new Set();

function triggerBackgroundRefresh(
    contestId,
    lockKey,
    owner
) {
    if (refreshingContests.has(contestId)) {
        if (owner) {
            releaseContestLock(lockKey, owner).catch(error => {
                console.error(
                    `Failed to release lock for contest ${contestId}:`,
                    error?.message ?? error
                );
            });
        }
        return;
    }

    refreshingContests.add(contestId);

    (async () => {
        try {
            await pushContestData(contestId);
        } catch (error) {
            console.error(
                `Background refresh failed for contest ${contestId}:`,
                error?.stack ?? error?.message ?? error
            );
        } finally {
            refreshingContests.delete(contestId);
            if (owner) {
                try {
                    await releaseContestLock(
                        lockKey,
                        owner
                    );
                } catch (releaseError) {
                    console.error(
                        `Redis lock release error for contest ${contestId}:`,
                        releaseError?.message ?? releaseError
                    );
                }
            }
        }
    })().catch(error => {
        console.error(
            `Unexpected background refresh error for contest ${contestId}:`,
            error?.stack ?? error?.message ?? error
        );
    });
}

export async function queryContestResults(
    contestID,
    userList
) {
    if (
        !userList
        || userList.length === 0
    ) {
        return {
            status: 200,
            body: []
        };
    }

    try {
        const refreshState =
            await contestNeedsRefresh(
                contestID
            );

        if (refreshState.needsRefresh) {
            const lockKey =
                `lock:contest:${contestID}`;

            const lockAttempt =
                await tryAcquireContestLock(
                    lockKey
                );

            if (lockAttempt.status === "acquired") {
                triggerBackgroundRefresh(
                    contestID,
                    lockKey,
                    lockAttempt.owner
                );
            } else if (lockAttempt.status === "unavailable") {
                if (!refreshingContests.has(contestID)) {
                    console.log(
                        `Redis unavailable; refreshing contest ${contestID} in background without distributed lock`
                    );

                    triggerBackgroundRefresh(
                        contestID,
                        lockKey,
                        null
                    );
                }
            }
        }

        if (!refreshState.hasData) {
            if (refreshState.inFailureBackoff) {
                return {
                    status: 503,
                    body: {
                        status: "failed",
                        retryAfterSeconds: refreshState.retryAfterSeconds
                    }
                };
            }

            return {
                status: 202,
                body: {
                    status: "computing"
                }
            };
        }

        const placeholders =
            userList
                .map(() => "?")
                .join(",");

        const sql = `
            SELECT *
            FROM contest_results
            WHERE contest_id = ?
              AND handle IN (${placeholders})
        `;

        const [rows] =
            await pool.execute(
                sql,
                [
                    contestID,
                    ...userList
                ]
            );

        if (refreshState.needsRefresh || refreshState.inFailureBackoff) {
            return {
                status: 200,
                body: {
                    data: rows,
                    stale: true
                }
            };
        }

        return {
            status: 200,
            body: rows
        };
    } catch (error) {
        if (
            isDbConnectionError(
                error
            )
        ) {
            console.log(
                "MySQL unavailable, calculating contest data without DB cache:",
                error.code
            );

            const rows =
                await queryContestResultsWithoutDb(
                    contestID,
                    userList
                );

            return {
                status: 200,
                body: rows
            };
        }

        console.log(
            "Query error:",
            error
        );

        throw error;
    }
}
