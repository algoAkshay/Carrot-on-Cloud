import FFTConv from './conv.js';
import binarySearch from './binsearch.js';
import pool from './db/mysql.js';

/**
 * Rating calculation code adapted from TLE at
 * https://github.com/cheran-senthil/TLE/blob/master/tle/util/ranklist/rating_calculator.py
 * originally developed by algmyr (https://github.com/algmyr) based on code by Mike Mirzayanov at
 * https://codeforces.com/contest/1/submission/13861109.
 *
 * The algorithm uses convolution via FFT for fast calculation.
 *
 * Calculation of performance, which is the rating at which delta is zero, written with the help
 * of ffao (https://codeforces.com/profile/ffao).
 */

const PRINT_PERFORMANCE = false;
const DEFAULT_RATING = 1400;
const RATING_IMPORT_MAX_AGE_SECONDS = 48 * 60 * 60;
const RATING_IMPORT_CACHE_TTL_MS = 10 * 60 * 1000;
export const RATING_CHANGES_GRACE_SECONDS = 24 * 60 * 60;
export const CODEFORCES_STANDINGS_TIMEOUT_MS = 60 * 1000;
export const CODEFORCES_RATING_CHANGES_TIMEOUT_MS = 60 * 1000;
export const CODEFORCES_RATED_LIST_TIMEOUT_MS = 180 * 1000;
export const CODEFORCES_RATINGS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const RATING_QUERY_CHUNK_SIZE = 1000;
let codeforcesRatingsCache = null;
let ratingImportHealthCache = null;

export class Contestant {
    constructor(handle, points, penalty, rating) {
        this.handle = handle;
        this.points = points;
        this.penalty = penalty;
        this.rating = rating;
        this.effectiveRating = rating == null ? DEFAULT_RATING : rating;

        this.rank = null;
        this.delta = null;
        this.performance = null;
    }
}

export class PredictResult {
    constructor(handle, rating, delta, performance, percentile = null) {
        this.handle = handle;
        this.rating = rating;
        this.delta = delta;
        this.performance = performance;
        this.percentile = percentile;
    }

    get effectiveRating() {
        return this.rating == null ? DEFAULT_RATING : this.rating;
    }
}

export function calculatePercentile(rank, total) {
    if (total <= 1 || rank == null) {
        return null;
    }

    return Math.round((1000 * (total - rank)) / (total - 1)) / 10;
}

export const MAX_RATING_LIMIT = 6000;
export const MIN_RATING_LIMIT = -500;
const RATING_RANGE_LEN = MAX_RATING_LIMIT - MIN_RATING_LIMIT;
const ELO_OFFSET = RATING_RANGE_LEN;
const RATING_OFFSET = -MIN_RATING_LIMIT;

// The probability of contestant with rating x winning versus contestant with rating y
// is given by ELO_WIN_PROB[y - x + ELO_OFFSET].
const ELO_WIN_PROB = new Array(2 * RATING_RANGE_LEN + 1);

for (let i = -RATING_RANGE_LEN; i <= RATING_RANGE_LEN; i++) {
    ELO_WIN_PROB[i + ELO_OFFSET] = 1 / (1 + Math.pow(10, i / 400));
}

const fftConv = new FFTConv(
    ELO_WIN_PROB.length + RATING_RANGE_LEN - 1
);

export class RatingCalculator {
    constructor(contestants) {
        this.contestants = contestants;
        this.seed = null;
        this.adjustment = null;
    }

    calculateDeltas(calcPerfs = false) {
        const startTime = performance.now();

        this.calcSeed();
        this.reassignRanks();
        this.calcDeltas();
        this.adjustDeltas();

        if (calcPerfs) {
            this.calcPerfs();
        }

        const endTime = performance.now();

        if (PRINT_PERFORMANCE) {
            console.info(
                `Deltas calculated in ${endTime - startTime}ms.`
            );
        }
    }

    calcSeed() {
        const counts = new Array(RATING_RANGE_LEN).fill(0);

        for (const c of this.contestants) {
            counts[c.effectiveRating + RATING_OFFSET] += 1;
        }

        // Expected rank for a contestant x is 1 + sum of ELO win probabilities
        // of every other contestant versus x.
        //
        // seed[r] is the expected rank of a contestant with rating r, who did
        // not participate in the contest, if he had participated.
        this.seed = fftConv.convolve(
            ELO_WIN_PROB,
            counts
        );

        for (let i = 0; i < this.seed.length; i++) {
            this.seed[i] += 1;
        }
    }

    getSeed(r, exclude) {
        // Expected rank assuming a contestant's rating were r,
        // excluding the contestant's original rating contribution.
        return (
            this.seed[r + ELO_OFFSET + RATING_OFFSET]
            - ELO_WIN_PROB[r - exclude + ELO_OFFSET]
        );
    }

    reassignRanks() {
        this.contestants.sort(
            (a, b) =>
                a.points !== b.points
                    ? b.points - a.points
                    : a.penalty - b.penalty
        );

        let lastPoints;
        let lastPenalty;
        let rank;

        for (let i = this.contestants.length - 1; i >= 0; i--) {
            const c = this.contestants[i];

            if (
                c.points !== lastPoints
                || c.penalty !== lastPenalty
            ) {
                lastPoints = c.points;
                lastPenalty = c.penalty;
                rank = i + 1;
            }

            c.rank = rank;
        }
    }

    calcDelta(contestant, assumedRating) {
        const c = contestant;

        const seed = this.getSeed(
            assumedRating,
            c.effectiveRating
        );

        const midRank = Math.sqrt(c.rank * seed);

        const needRating = this.rankToRating(
            midRank,
            c.effectiveRating
        );

        return Math.trunc(
            (needRating - assumedRating) / 2
        );
    }

    calcDeltas() {
        for (const c of this.contestants) {
            c.delta = this.calcDelta(
                c,
                c.effectiveRating
            );
        }
    }

    rankToRating(rank, selfRating) {
        return binarySearch(
            2,
            MAX_RATING_LIMIT,
            rating =>
                this.getSeed(
                    rating,
                    selfRating
                ) < rank
        ) - 1;
    }

    adjustDeltas() {
        this.contestants.sort(
            (a, b) =>
                b.effectiveRating - a.effectiveRating
        );

        const n = this.contestants.length;

        {
            const deltaSum =
                this.contestants.reduce(
                    (a, b) => a + b.delta,
                    0
                );

            const inc =
                Math.trunc(-deltaSum / n) - 1;

            this.adjustment = inc;

            for (const c of this.contestants) {
                c.delta += inc;
            }
        }

        {
            const zeroSumCount =
                Math.min(
                    4 * Math.round(Math.sqrt(n)),
                    n
                );

            const deltaSum =
                this.contestants
                    .slice(0, zeroSumCount)
                    .reduce(
                        (a, b) => a + b.delta,
                        0
                    );

            const inc =
                Math.min(
                    Math.max(
                        Math.trunc(
                            -deltaSum / zeroSumCount
                        ),
                        -10
                    ),
                    0
                );

            this.adjustment += inc;

            for (const c of this.contestants) {
                c.delta += inc;
            }
        }
    }

    calcPerfs() {
        // Approximate performance rating where delta becomes zero.
        for (const c of this.contestants) {
            c.performance = binarySearch(
                MIN_RATING_LIMIT,
                MAX_RATING_LIMIT,
                assumedRating =>
                    this.calcDelta(
                        c,
                        assumedRating
                    ) + this.adjustment <= 0
            );
        }
    }
}

export function predict(
    contestants,
    calcPerfs = false
) {
    if (contestants.length === 0) {
        return [];
    }

    new RatingCalculator(
        contestants
    ).calculateDeltas(calcPerfs);

    const total = contestants.length;

    return contestants.map(
        c =>
            new PredictResult(
                c.handle,
                c.rating,
                c.delta,
                c.performance,
                calculatePercentile(c.rank, total)
            )
    );
}

async function isRatingImportHealthy() {
    const now = Date.now();
    if (
        ratingImportHealthCache
        && now - ratingImportHealthCache.checkedAt < RATING_IMPORT_CACHE_TTL_MS
    ) {
        return ratingImportHealthCache.healthy;
    }

    const [rows] =
        await pool.execute(
            `SELECT TIMESTAMPDIFF(SECOND, last_success_at, NOW()) AS age_seconds
             FROM rating_import
             WHERE id = 1`
        );

    const ageSeconds =
        rows[0]?.age_seconds;

    const healthy =
        rows.length > 0
        && ageSeconds != null
        && ageSeconds <= RATING_IMPORT_MAX_AGE_SECONDS;

    if (!healthy) {
        const reason =
            rows.length === 0 || ageSeconds == null
                ? "no rating_import row found"
                : `rating_import last_success_at is ${Math.round(ageSeconds / 3600)}h old (> 48h)`;

        console.warn(
            `rating_import health check failed (${reason}); using Codeforces ratedList fallback`
        );
    }

    ratingImportHealthCache = {
        healthy,
        checkedAt: now
    };

    return healthy;
}

async function loadRatings(contestants) {
    if (contestants.length === 0) {
        return;
    }

    let ratings;
    let useFallback = false;

    try {
        const healthy =
            await isRatingImportHealthy();

        if (!healthy) {
            console.warn(
                "Using Codeforces ratedList fallback instead of ratingtable"
            );

            useFallback = true;
        } else {
            const handles =
                contestants.map(
                    user => user.handle
                );

            ratings = new Map();

            for (
                let i = 0;
                i < handles.length;
                i += RATING_QUERY_CHUNK_SIZE
            ) {
                const chunk = handles.slice(
                    i,
                    i + RATING_QUERY_CHUNK_SIZE
                );
                const placeholders =
                    chunk
                        .map(() => "?")
                        .join(",");

                const [rows] =
                    await pool.execute(
                        `SELECT handle, rating
                         FROM ratingtable
                         WHERE handle IN (${placeholders})`,
                        chunk
                    );

                for (const row of rows) {
                    ratings.set(
                        row.handle,
                        row.rating
                    );
                }
            }
        }
    } catch (error) {
        console.log(
            "Could not load ratings from MySQL, falling back to Codeforces ratedList:",
            error.code ?? error.message
        );

        useFallback = true;
    }

    if (useFallback) {
        ratings =
            await loadCodeforcesRatings();
    }

    for (const user of contestants) {
        const rating =
            ratings.get(user.handle);

        user.rating =
            rating == null
                ? DEFAULT_RATING
                : rating;

        user.effectiveRating =
            user.rating;
    }
}

/**
 * For finished rated contests, Codeforces exposes the exact users who
 * received rating changes along with their rating before the contest.
 *
 * This solves two problems:
 * 1. We don't accidentally use post-contest/current ratings.
 * 2. We only include users who were actually part of the rated update.
 */
async function loadContestRatingChanges(contestId) {
    try {
        const res = await fetch(
            `https://codeforces.com/api/contest.ratingChanges?contestId=${contestId}`,
            {
                headers: {
                    "User-Agent": "carrot-on-cloud"
                },
                signal: AbortSignal.timeout(CODEFORCES_RATING_CHANGES_TIMEOUT_MS)
            }
        );

        const data = await res.json();

        if (res.ok !== false && data?.status === "OK" && Array.isArray(data.result)) {
            if (data.result.length === 0) {
                return { status: "empty", ratings: null };
            }

            return {
                status: "ok",
                ratings: new Map(
                    data.result.map(
                        change => [
                            change.handle,
                            change.oldRating
                        ]
                    )
                )
            };
        }

        if (
            data?.status === "FAILED"
            && typeof data.comment === "string"
            && /rating changes are unavailable/i.test(data.comment)
        ) {
            return { status: "unavailable", ratings: null };
        }

        return { status: "error", ratings: null };
    } catch (error) {
        console.log(
            `Rating changes unavailable for contest ${contestId}:`,
            error.message
        );

        return { status: "error", ratings: null };
    }
}

export async function loadCodeforcesRatings() {
    const now = Date.now();
    if (
        codeforcesRatingsCache
        && now < codeforcesRatingsCache.expiresAt
    ) {
        return codeforcesRatingsCache.promise;
    }

    const entry = {
        promise: null,
        expiresAt: now + CODEFORCES_RATINGS_CACHE_TTL_MS
    };

    entry.promise = fetch(
        "https://codeforces.com/api/user.ratedList?activeOnly=false&includeRetired=true",
        {
            headers: {
                "User-Agent": "carrot-on-cloud"
            },
            signal: AbortSignal.timeout(CODEFORCES_RATED_LIST_TIMEOUT_MS)
        }
    ).then(async res => {
        const data = await res.json();

        if (data.status !== "OK") {
            throw new Error(
                `Codeforces API returned status ${data.status}: ${data.comment ?? "unknown error"}`
            );
        }

        entry.expiresAt = Date.now() + CODEFORCES_RATINGS_CACHE_TTL_MS;

        return new Map(
            data.result.map(
                user => [
                    user.handle,
                    user.rating
                ]
            )
        );
    }).catch(error => {
        if (codeforcesRatingsCache === entry) {
            codeforcesRatingsCache = null;
        }
        throw error;
    });

    codeforcesRatingsCache = entry;
    return entry.promise;
}

async function getUser(
    contestID,
    contestants
) {
    const standings =
        await fetch(
            `https://codeforces.com/api/contest.standings?contestId=${contestID}`,
            {
                signal: AbortSignal.timeout(CODEFORCES_STANDINGS_TIMEOUT_MS)
            }
        );

    const data =
        await standings.json();

    if (data.status !== "OK") {
        throw new Error(
            `Codeforces API returned status ${data.status}: ${data.comment ?? "unknown error"}`
        );
    }

    const result = data.result;
    const rows = result.rows;

    /**
     * If the contest is finished, try to use Codeforces' authoritative
     * rating-change list.
     *
     * That list contains only users who actually received rating changes
     * and gives us their exact pre-contest rating.
     */
    const ratingChangesResult =
        result.contest.phase === "FINISHED"
            ? await loadContestRatingChanges(
                contestID
            )
            : null;

    const historicalRatings =
        ratingChangesResult?.status === "ok"
            ? ratingChangesResult.ratings
            : null;

    if (
        historicalRatings
        && historicalRatings.size > 0
    ) {
        for (const user of rows) {
            const handle =
                user.party.members[0]?.handle;

            if (
                !handle
                || !historicalRatings.has(handle)
            ) {
                continue;
            }

            contestants.push(
                new Contestant(
                    handle,
                    user.points,
                    user.penalty,
                    historicalRatings.get(
                        handle
                    )
                )
            );
        }
    } else {
        /**
         * During an ongoing contest, ratingChanges is not available yet.
         *
         * Only include normal contestants here. This excludes practice,
         * virtual and out-of-competition submissions.
         */
        for (const user of rows) {
            if (
                user.party.participantType
                !== "CONTESTANT"
            ) {
                continue;
            }

            const handle =
                user.party.members[0]?.handle;

            if (!handle) {
                continue;
            }

            contestants.push(
                new Contestant(
                    handle,
                    user.points,
                    user.penalty
                )
            );
        }

        await loadRatings(contestants);
    }

    return {
        contest: result.contest,
        ratingChangesStatus: ratingChangesResult?.status ?? null
    };
}

export function shouldFinalizeContest(
    contest,
    ratingChangesStatus,
    nowSeconds = Math.floor(Date.now() / 1000)
) {
    if (contest?.phase !== "FINISHED") {
        return false;
    }

    if (ratingChangesStatus === "ok") {
        return true;
    }

    if (
        ratingChangesStatus === "unavailable"
        && Number.isFinite(contest.startTimeSeconds)
        && Number.isFinite(contest.durationSeconds)
    ) {
        const contestEndSeconds =
            contest.startTimeSeconds + contest.durationSeconds;
        return nowSeconds - contestEndSeconds >= RATING_CHANGES_GRACE_SECONDS;
    }

    return false;
}

// Main function to use when the caller also needs the Codeforces contest phase.
export async function getContestDataWithMetadata(
    contestId
) {
    const contestants = [];

    const { contest, ratingChangesStatus } =
        await getUser(
            contestId,
            contestants
        );

    return {
        contestData:
            predict(
                contestants,
                true
            ),
        contest,
        isFinal: shouldFinalizeContest(contest, ratingChangesStatus)
    };
}

export default async function getDataForContest(
    contestId
) {
    const { contestData } =
        await getContestDataWithMetadata(
            contestId
        );

    return contestData;
}

// getDataForContest(2191);
