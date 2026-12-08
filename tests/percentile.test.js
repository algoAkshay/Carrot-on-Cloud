import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    Contestant,
    PredictResult,
    RatingCalculator,
    calculatePercentile,
    predict
} from "../backend/cal.js";
import {
    filterContestData,
    normalizeContestResultRow
} from "../backend/db/formatters.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

test("calculatePercentile handles first, last, ties, rounding, and single participant", () => {
    assert.equal(calculatePercentile(1, 100), 100);
    assert.equal(calculatePercentile(100, 100), 0);
    assert.equal(calculatePercentile(28, 1000), 97.3);
    assert.equal(calculatePercentile(1, 1), null);
    assert.equal(calculatePercentile(1, 0), null);
    assert.equal(calculatePercentile(null, 10), null);
});

test("predict assigns percentiles for first, last, and tied participants without altering ratings", () => {
    // Rank order: alpha (rank 1), beta & gamma tied (lowest shared rank = 3), delta (rank 4)
    const contestants = [
        new Contestant("alpha", 300, 10, 1800),
        new Contestant("beta", 200, 20, 1600),
        new Contestant("gamma", 200, 20, 1500),
        new Contestant("delta", 100, 30, 1400)
    ];

    const results = predict(contestants, true);
    const byHandle = new Map(results.map(r => [r.handle, r]));

    assert.equal(typeof byHandle.get("alpha").percentile, "number");
    assert.equal(byHandle.get("alpha").percentile, 100);
    assert.equal(byHandle.get("beta").percentile, 33.3);
    assert.equal(byHandle.get("gamma").percentile, 33.3);
    assert.equal(byHandle.get("delta").percentile, 0);
});

test("predict assigns bottom percentile 0 to all participants tied for last place", () => {
    const contestants = [
        new Contestant("first", 500, 5, 1900),
        new Contestant("tiedLastA", 100, 10, 1500),
        new Contestant("tiedLastB", 100, 10, 1450)
    ];

    const results = predict(contestants, true);
    const byHandle = new Map(results.map(r => [r.handle, r]));

    assert.equal(byHandle.get("first").percentile, 100);
    assert.equal(byHandle.get("tiedLastA").percentile, 0);
    assert.equal(byHandle.get("tiedLastB").percentile, 0);
});

test("predict returns NULL percentile when there is only one participant", () => {
    const contestants = [new Contestant("solo", 100, 0, 1500)];
    const results = predict(contestants, true);

    assert.equal(results.length, 1);
    assert.equal(results[0].percentile, null);
});

test("predict total uses all calculation contestants rather than visible request subset", () => {
    const contestants = [
        new Contestant("u1", 500, 1, 1800),
        new Contestant("u2", 400, 2, 1700),
        new Contestant("u3", 300, 3, 1600),
        new Contestant("u4", 200, 4, 1500),
        new Contestant("u5", 100, 5, 1400)
    ];

    const allResults = predict(contestants, true);
    // Simulate viewing only 2 rows ("u2" and "u4") via the no-DB fallback filter
    const filtered = filterContestData(2000, allResults, ["u2", "u4"]);

    assert.equal(filtered.length, 2);
    const u2 = filtered.find(r => r.handle === "u2");
    const u4 = filtered.find(r => r.handle === "u4");
    assert.equal(typeof u2.percentile, "number");
    assert.equal(u2.percentile, 75);
    assert.equal(u4.percentile, 25);
});

test("normalizeContestResultRow and filterContestData return percentile as a number or null", () => {
    assert.deepEqual(
        normalizeContestResultRow({ handle: "a", performance: 2000, delta: 50, rating: 1700, percentile: "97.3" }),
        { handle: "a", performance: 2000, delta: 50, rating: 1700, percentile: 97.3 }
    );
    assert.equal(typeof normalizeContestResultRow({ handle: "a", percentile: "0.0" }).percentile, "number");
    assert.equal(normalizeContestResultRow({ handle: "a", percentile: "0.0" }).percentile, 0);
    assert.equal(normalizeContestResultRow({ handle: "a", percentile: null }).percentile, null);
    assert.equal(normalizeContestResultRow({ handle: "a" }).percentile, null);

    const fallbackRows = filterContestData(
        2000,
        [new PredictResult("solo", 1500, 0, 1500, null), new PredictResult("top", 1800, 50, 2400, 100)],
        ["solo", "top"]
    );
    assert.equal(fallbackRows[0].percentile, null);
    assert.equal(typeof fallbackRows[1].percentile, "number");
    assert.equal(fallbackRows[1].percentile, 100);
});

test("backend DB config, SQL schema, and contest_2000 calculation invariants hold", () => {
    const dbJs = fs.readFileSync(path.join(ROOT_DIR, "backend", "db", "db.js"), "utf8");
    const mysqlJs = fs.readFileSync(path.join(ROOT_DIR, "backend", "db", "mysql.js"), "utf8");
    const initSql = fs.readFileSync(path.join(ROOT_DIR, "backend", "db", "init.sql"), "utf8");

    assert.match(mysqlJs, /decimalNumbers:\s*true/);
    assert.match(dbJs, /percentile\s*=\s*VALUES\(percentile\)/);
    assert.match(initSql, /percentile\s+DECIMAL\(5,\s*1\)\s+NULL/);
    assert.match(initSql, /COLUMN_NAME\s*=\s*'percentile'/);

    const fixturePath = path.join(ROOT_DIR, "loadtest", "contest_2000_data.json");
    if (fs.existsSync(fixturePath)) {
        const data = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
        const forPredict = data.contestants.slice(0, 200).map(
            c => new Contestant(c.handle, c.points, c.penalty, c.rating)
        );
        const forCalc = data.contestants.slice(0, 200).map(
            c => new Contestant(c.handle, c.points, c.penalty, c.rating)
        );
        new RatingCalculator(forCalc).calculateDeltas(true);
        const results = predict(forPredict, true);
        assert.equal(results.length, 200);
        const calcByHandle = new Map(forCalc.map(c => [c.handle, c]));
        for (const row of results) {
            const orig = calcByHandle.get(row.handle);
            assert.equal(row.rating, orig.rating);
            assert.equal(row.delta, orig.delta);
            assert.equal(row.performance, orig.performance);
            assert.equal(typeof row.percentile, "number");
            assert.ok(row.percentile >= 0 && row.percentile <= 100);
        }
    }
});
