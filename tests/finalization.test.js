import test, { after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import {
    RATING_CHANGES_GRACE_SECONDS,
    getContestDataWithMetadata,
    shouldFinalizeContest
} from "../backend/cal.js";
import pool from "../backend/db/mysql.js";
import redis from "../backend/db/redis.js";
import { pushContestData, queryContestResults } from "../backend/db/db.js";

function makeStandingsResponse(contest, handles = ["alice", "bob"]) {
    return {
        ok: true,
        status: 200,
        async json() {
            return {
                status: "OK",
                result: {
                    contest,
                    rows: handles.map((handle, index) => ({
                        party: {
                            participantType: "CONTESTANT",
                            members: [{ handle }]
                        },
                        points: 1000 - index * 100,
                        penalty: index * 10
                    }))
                }
            };
        }
    };
}

function createMockDbState(initialRatings = { alice: 1500, bob: 1450 }) {
    const contests = new Map();
    const results = new Map();
    const ratings = new Map(Object.entries(initialRatings));
    const queries = [];

    function makeKey(contestId, handle) {
        return `${contestId}:${handle}`;
    }

    const executeMock = mock.method(pool, "execute", async (sql, params = []) => {
        const normalized = sql.replace(/\s+/g, " ").trim();
        queries.push({ sql: normalized, params });

        if (normalized.startsWith("SELECT TIMESTAMPDIFF(SECOND, last_success_at, NOW())")) {
            return [[{ age_seconds: 60 }]];
        }

        if (normalized.startsWith("SELECT handle, rating FROM ratingtable")) {
            const rows = params
                .filter(handle => ratings.has(handle))
                .map(handle => ({ handle, rating: ratings.get(handle) }));
            return [rows];
        }

        if (normalized.startsWith("INSERT INTO contests (contest_id, status, last_attempt_at)")) {
            const [contestId] = params;
            const prev = contests.get(contestId) ?? {
                contest_id: contestId,
                phase: null,
                is_final: 0,
                refreshed_at: null,
                age_seconds: null,
                attempt_age_seconds: 0
            };
            contests.set(contestId, {
                ...prev,
                status: "computing",
                last_attempt_at: new Date(),
                attempt_age_seconds: 0
            });
            return [{ affectedRows: 1 }];
        }

        if (normalized.startsWith("UPDATE contest_results SET is_final = 1")) {
            const [contestId] = params;
            for (const row of results.values()) {
                if (row.contest_id === contestId) {
                    row.is_final = 1;
                }
            }
            return [{ affectedRows: 1 }];
        }

        if (normalized.startsWith("INSERT INTO contests (contest_id, phase, is_final, refreshed_at, status)")) {
            const [contestId, phase, isFinal] = params;
            const prev = contests.get(contestId) ?? {};
            contests.set(contestId, {
                ...prev,
                contest_id: contestId,
                phase,
                is_final: isFinal,
                refreshed_at: new Date(),
                status: "idle",
                age_seconds: 0
            });
            return [{ affectedRows: 1 }];
        }

        if (normalized.startsWith("INSERT INTO contests (contest_id, status)")) {
            const [contestId] = params;
            const prev = contests.get(contestId) ?? {
                contest_id: contestId,
                phase: null,
                is_final: 0,
                refreshed_at: null,
                age_seconds: null
            };
            contests.set(contestId, {
                ...prev,
                status: "failed"
            });
            return [{ affectedRows: 1 }];
        }

        if (normalized.includes("FROM contests WHERE contest_id = ?")) {
            const [contestId] = params;
            const row = contests.get(contestId);
            return [row ? [row] : []];
        }

        if (normalized.startsWith("SELECT * FROM contest_results")) {
            const [contestId, ...handles] = params;
            const rows = handles
                .map(h => results.get(makeKey(contestId, h)))
                .filter(Boolean);
            return [rows];
        }

        throw new Error(`Unexpected pool.execute SQL in test: ${normalized}`);
    });

    const queryMock = mock.method(pool, "query", async (sql, params = []) => {
        const normalized = sql.replace(/\s+/g, " ").trim();
        queries.push({ sql: normalized, params });

        if (normalized.startsWith("INSERT INTO contest_results")) {
            const [batch] = params;
            for (const [contestId, handle, performance, delta, rating, percentile, isFinal] of batch) {
                results.set(makeKey(contestId, handle), {
                    contest_id: contestId,
                    handle,
                    performance,
                    delta,
                    rating,
                    percentile,
                    is_final: isFinal
                });
            }
            return [{ affectedRows: batch.length }];
        }

        throw new Error(`Unexpected pool.query SQL in test: ${normalized}`);
    });

    return { contests, results, queries, executeMock, queryMock };
}

beforeEach(() => {
    mock.restoreAll();
});

after(async () => {
    mock.restoreAll();
    if (redis.isOpen) {
        await redis.quit().catch(() => redis.disconnect());
    }
    await pool.end().catch(() => {});
});

test("shouldFinalizeContest enforces RATING_CHANGES_GRACE_SECONDS boundary", () => {
    assert.equal(RATING_CHANGES_GRACE_SECONDS, 24 * 60 * 60);

    const contest = {
        id: 3000,
        phase: "FINISHED",
        startTimeSeconds: 1_700_000_000,
        durationSeconds: 7200
    };
    const contestEnd = contest.startTimeSeconds + contest.durationSeconds;

    assert.equal(shouldFinalizeContest({ ...contest, phase: "CODING" }, "ok", contestEnd + 999999), false);
    assert.equal(shouldFinalizeContest(contest, "ok", contestEnd + 10), true);
    assert.equal(shouldFinalizeContest(contest, "empty", contestEnd + RATING_CHANGES_GRACE_SECONDS + 100), false);
    assert.equal(shouldFinalizeContest(contest, "error", contestEnd + RATING_CHANGES_GRACE_SECONDS + 100), false);
    assert.equal(
        shouldFinalizeContest(contest, "unavailable", contestEnd + RATING_CHANGES_GRACE_SECONDS - 1),
        false
    );
    assert.equal(
        shouldFinalizeContest(contest, "unavailable", contestEnd + RATING_CHANGES_GRACE_SECONDS),
        true
    );
    assert.equal(
        shouldFinalizeContest({ id: 3000, phase: "FINISHED" }, "unavailable", contestEnd + RATING_CHANGES_GRACE_SECONDS),
        false
    );
});

test("finished contest with empty ratingChanges stays non-final and refreshes when official changes arrive", async () => {
    const db = createMockDbState({ alice: 1500, bob: 1450 });
    const nowSeconds = Math.floor(Date.now() / 1000);
    const contest = {
        id: 3001,
        phase: "FINISHED",
        startTimeSeconds: nowSeconds - 8000,
        durationSeconds: 7200
    };

    let ratingChangesPayload = { status: "OK", result: [] };

    mock.method(globalThis, "fetch", async (url) => {
        if (String(url).includes("contest.standings")) {
            return makeStandingsResponse(contest);
        }
        if (String(url).includes("contest.ratingChanges")) {
            return {
                ok: true,
                status: 200,
                async json() {
                    return ratingChangesPayload;
                }
            };
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
    });

    // 1. Finished contest with empty official ratingChanges -> provisional, is_final = 0
    await pushContestData(3001);

    assert.equal(db.contests.get(3001).phase, "FINISHED");
    assert.equal(db.contests.get(3001).is_final, 0);
    assert.equal(db.results.get("3001:alice").is_final, 0);
    assert.equal(db.results.get("3001:alice").rating, 1500);
    assert.equal(
        db.queries.some(q => q.sql.startsWith("UPDATE contest_results SET is_final = 1")),
        false
    );

    // Simulate > 5 minutes elapsed so the next request considers the cached entry stale
    db.contests.get(3001).age_seconds = 301;

    // 2. Official ratingChanges arrive later -> next refresh marks is_final = 1
    ratingChangesPayload = {
        status: "OK",
        result: [
            { handle: "alice", oldRating: 1620 },
            { handle: "bob", oldRating: 1410 }
        ]
    };

    let markIdleResolve;
    const backgroundDone = new Promise(resolve => {
        markIdleResolve = resolve;
    });
    const origExecute = pool.execute;
    mock.method(pool, "execute", async (sql, params) => {
        const res = await origExecute.call(pool, sql, params);
        if (String(sql).includes("INSERT INTO contests (contest_id, phase, is_final, refreshed_at, status)")) {
            markIdleResolve();
        }
        return res;
    });

    const staleResponse = await queryContestResults(3001, ["alice"]);
    assert.equal(staleResponse.status, 200);
    assert.equal(staleResponse.body.stale, true);
    assert.equal(staleResponse.body.data[0].rating, 1500);

    await backgroundDone;
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.equal(db.contests.get(3001).is_final, 1);
    assert.equal(db.results.get("3001:alice").is_final, 1);
    assert.equal(db.results.get("3001:alice").rating, 1620);

    // 3. Subsequent request returns final data directly (no stale flag, no refresh)
    const finalResponse = await queryContestResults(3001, ["alice"]);
    assert.equal(finalResponse.status, 200);
    assert.equal(Array.isArray(finalResponse.body), true);
    assert.equal(finalResponse.body[0].rating, 1620);
});

test("legitimately unrated contest becomes final only after RATING_CHANGES_GRACE_SECONDS", async () => {
    const db = createMockDbState({ alice: 1500, bob: 1450 });
    const nowSeconds = Math.floor(Date.now() / 1000);
    let contest = {
        id: 3002,
        phase: "FINISHED",
        startTimeSeconds: nowSeconds - 7200 - (RATING_CHANGES_GRACE_SECONDS - 120),
        durationSeconds: 7200
    };

    mock.method(globalThis, "fetch", async (url) => {
        if (String(url).includes("contest.standings")) {
            return makeStandingsResponse(contest);
        }
        if (String(url).includes("contest.ratingChanges")) {
            return {
                ok: false,
                status: 400,
                async json() {
                    return {
                        status: "FAILED",
                        comment: "contestId: Rating changes are unavailable for this contest"
                    };
                }
            };
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
    });

    // Before 24h grace period -> stays non-final
    await pushContestData(3002);
    assert.equal(db.contests.get(3002).is_final, 0);
    assert.equal(db.results.get("3002:alice").is_final, 0);

    // Past 24h grace period -> becomes final
    contest = {
        ...contest,
        startTimeSeconds: nowSeconds - 7200 - RATING_CHANGES_GRACE_SECONDS - 60
    };
    await pushContestData(3002);
    assert.equal(db.contests.get(3002).is_final, 1);
    assert.equal(db.results.get("3002:alice").is_final, 1);
});

test("API error on ratingChanges or standings keeps contest non-final and refreshable", async () => {
    const db = createMockDbState({ alice: 1500, bob: 1450 });
    const nowSeconds = Math.floor(Date.now() / 1000);
    const oldFinishedContest = {
        id: 3003,
        phase: "FINISHED",
        startTimeSeconds: nowSeconds - 7200 - (RATING_CHANGES_GRACE_SECONDS * 2),
        durationSeconds: 7200
    };

    let mode = "ratingChanges503";

    mock.method(globalThis, "fetch", async (url) => {
        if (String(url).includes("contest.standings")) {
            if (mode === "standingsError") {
                throw new Error("network timeout");
            }
            return makeStandingsResponse(oldFinishedContest);
        }
        if (String(url).includes("contest.ratingChanges")) {
            if (mode === "ratingChanges503") {
                return {
                    ok: false,
                    status: 503,
                    async json() {
                        throw new SyntaxError("Unexpected token < in JSON");
                    }
                };
            }
            if (mode === "rateLimit") {
                return {
                    ok: false,
                    status: 400,
                    async json() {
                        return { status: "FAILED", comment: "Call limit exceeded" };
                    }
                };
            }
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
    });

    // Even well past 24h, an API error must NOT finalize
    const meta503 = await getContestDataWithMetadata(3003);
    assert.equal(meta503.isFinal, false);

    mode = "rateLimit";
    await pushContestData(3003);
    assert.equal(db.contests.get(3003).is_final, 0);
    assert.equal(db.results.get("3003:alice").is_final, 0);

    // Standings API failure sets status='failed' while keeping is_final=0 so retry works after backoff
    mode = "standingsError";
    await assert.rejects(() => pushContestData(3003), /network timeout/);
    assert.equal(db.contests.get(3003).status, "failed");
    assert.equal(db.contests.get(3003).is_final, 0);

    // After 60s failure backoff passes, queryContestResults still returns stale data and triggers refresh
    db.contests.get(3003).age_seconds = 301;
    db.contests.get(3003).attempt_age_seconds = 61;

    let retryAttemptedResolve;
    const retryAttempted = new Promise(resolve => {
        retryAttemptedResolve = resolve;
    });
    const origExecute = pool.execute;
    mock.method(pool, "execute", async (sql, params) => {
        const res = await origExecute.call(pool, sql, params);
        if (String(sql).includes("INSERT INTO contests (contest_id, status)")) {
            retryAttemptedResolve();
        }
        return res;
    });

    const staleDuringRetry = await queryContestResults(3003, ["alice"]);
    assert.equal(staleDuringRetry.status, 200);
    assert.equal(staleDuringRetry.body.stale, true);

    await retryAttempted;
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(db.contests.get(3003).is_final, 0);
});
