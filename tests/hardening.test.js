import test, { after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    CODEFORCES_RATED_LIST_TIMEOUT_MS,
    CODEFORCES_RATING_CHANGES_TIMEOUT_MS,
    CODEFORCES_RATINGS_CACHE_TTL_MS,
    CODEFORCES_STANDINGS_TIMEOUT_MS,
    RATING_QUERY_CHUNK_SIZE,
    getContestDataWithMetadata,
    loadCodeforcesRatings
} from "../backend/cal.js";
import pool from "../backend/db/mysql.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

beforeEach(() => {
    mock.restoreAll();
});

after(async () => {
    mock.restoreAll();
    await pool.end().catch(() => {});
});

test("master.js disables the X-Powered-By header", () => {
    const masterSrc = fs.readFileSync(path.join(ROOT_DIR, "backend", "master.js"), "utf8");
    assert.match(masterSrc, /app\.disable\(\s*["']x-powered-by["']\s*\)/);
});

test("every Codeforces API fetch call passes the expected AbortSignal timeout", async () => {
    assert.equal(CODEFORCES_STANDINGS_TIMEOUT_MS, 60_000);
    assert.equal(CODEFORCES_RATING_CHANGES_TIMEOUT_MS, 60_000);
    assert.equal(CODEFORCES_RATED_LIST_TIMEOUT_MS, 180_000);

    const observedSignals = [];
    const timeoutCalls = [];
    const originalAbortSignalTimeout = AbortSignal.timeout;
    mock.method(AbortSignal, "timeout", (ms) => {
        timeoutCalls.push(ms);
        return originalAbortSignalTimeout.call(AbortSignal, ms);
    });

    mock.method(pool, "execute", async (sql) => {
        const normalized = sql.replace(/\s+/g, " ").trim();
        if (normalized.startsWith("SELECT TIMESTAMPDIFF(SECOND, last_success_at, NOW())")) {
            return [[{ age_seconds: 999999 }]];
        }
        throw new Error(`Unexpected SQL: ${normalized}`);
    });

    mock.method(globalThis, "fetch", async (url, options = {}) => {
        observedSignals.push({ url: String(url), signal: options.signal });

        if (String(url).includes("contest.standings")) {
            return {
                ok: true,
                status: 200,
                async json() {
                    return {
                        status: "OK",
                        result: {
                            contest: { id: 4001, phase: "FINISHED", startTimeSeconds: 1000, durationSeconds: 7200 },
                            rows: [
                                { party: { participantType: "CONTESTANT", members: [{ handle: "u1" }] }, points: 100, penalty: 1 }
                            ]
                        }
                    };
                }
            };
        }
        if (String(url).includes("contest.ratingChanges")) {
            return {
                ok: true,
                status: 200,
                async json() {
                    return { status: "OK", result: [] };
                }
            };
        }
        if (String(url).includes("user.ratedList")) {
            return {
                ok: true,
                status: 200,
                async json() {
                    return { status: "OK", result: [{ handle: "u1", rating: 1550 }] };
                }
            };
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
    });

    await getContestDataWithMetadata(4001);

    assert.equal(observedSignals.length, 3);
    for (const entry of observedSignals) {
        assert.ok(entry.signal instanceof AbortSignal, `Missing AbortSignal for ${entry.url}`);
    }
    assert.deepEqual(timeoutCalls, [
        CODEFORCES_STANDINGS_TIMEOUT_MS,
        CODEFORCES_RATING_CHANGES_TIMEOUT_MS,
        CODEFORCES_RATED_LIST_TIMEOUT_MS
    ]);
});

test("loadCodeforcesRatings caches for 6 hours and refreshes after TTL expires", async () => {
    assert.equal(CODEFORCES_RATINGS_CACHE_TTL_MS, 6 * 60 * 60 * 1000);

    let nowMs = Date.now() + CODEFORCES_RATINGS_CACHE_TTL_MS + 1000;
    mock.method(Date, "now", () => nowMs);

    let fetchCount = 0;
    mock.method(globalThis, "fetch", async () => {
        fetchCount++;
        return {
            ok: true,
            status: 200,
            async json() {
                return {
                    status: "OK",
                    result: [{ handle: "tourist", rating: 3800 + fetchCount }]
                };
            }
        };
    });

    const first = await loadCodeforcesRatings();
    assert.equal(fetchCount, 1);
    assert.equal(first.get("tourist"), 3801);

    // Within 6 hours -> served from cache
    nowMs += CODEFORCES_RATINGS_CACHE_TTL_MS - 1000;
    const second = await loadCodeforcesRatings();
    assert.equal(fetchCount, 1);
    assert.equal(second.get("tourist"), 3801);

    // At/after 6 hours -> refreshed
    nowMs += 1000;
    const third = await loadCodeforcesRatings();
    assert.equal(fetchCount, 2);
    assert.equal(third.get("tourist"), 3802);
});

test("loadRatings chunks large handle lists into batches of 1000", async () => {
    assert.equal(RATING_QUERY_CHUNK_SIZE, 1000);

    // Bypass any cached rating_import health state from earlier tests
    const futureMs = Date.now() + 15 * 60 * 1000;
    mock.method(Date, "now", () => futureMs);

    const chunkLengths = [];

    mock.method(pool, "execute", async (sql, params = []) => {
        const normalized = sql.replace(/\s+/g, " ").trim();
        if (normalized.startsWith("SELECT TIMESTAMPDIFF(SECOND, last_success_at, NOW())")) {
            return [[{ age_seconds: 60 }]];
        }
        if (normalized.startsWith("SELECT handle, rating FROM ratingtable")) {
            chunkLengths.push(params.length);
            return [params.map((handle, i) => ({ handle, rating: 1200 + (i % 500) }))];
        }
        throw new Error(`Unexpected SQL: ${normalized}`);
    });

    const totalUsers = 2050;
    mock.method(globalThis, "fetch", async (url) => {
        if (String(url).includes("contest.standings")) {
            return {
                ok: true,
                status: 200,
                async json() {
                    return {
                        status: "OK",
                        result: {
                            contest: { id: 4002, phase: "CODING", startTimeSeconds: 1000, durationSeconds: 7200 },
                            rows: Array.from({ length: totalUsers }, (_, i) => ({
                                party: { participantType: "CONTESTANT", members: [{ handle: `user_${i}` }] },
                                points: totalUsers - i,
                                penalty: i
                            }))
                        }
                    };
                }
            };
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const { contestData } = await getContestDataWithMetadata(4002);
    assert.deepEqual(chunkLengths, [1000, 1000, 50]);
    assert.equal(contestData.length, totalUsers);
    assert.equal(contestData.find(u => u.handle === "user_2049").rating, 1249);
});
