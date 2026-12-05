import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Contestant, PredictResult, RatingCalculator } from "../backend/cal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTEST_ID = Number(process.env.CONTEST_ID || 2000);
const DATA_PATH = path.join(__dirname, `contest_${CONTEST_ID}_data.json`);

async function fetchAndSaveContestData(contestId, outPath) {
    const standingsRes = await fetch(
        `https://codeforces.com/api/contest.standings?contestId=${contestId}`
    );
    const standingsJson = await standingsRes.json();
    if (standingsJson.status !== "OK") {
        throw new Error(`contest.standings failed: ${standingsJson.comment ?? standingsJson.status}`);
    }

    const rcRes = await fetch(
        `https://codeforces.com/api/contest.ratingChanges?contestId=${contestId}`,
        { headers: { "User-Agent": "carrot-on-cloud" } }
    );
    const rcJson = await rcRes.json();
    if (rcJson.status !== "OK") {
        throw new Error(`contest.ratingChanges failed: ${rcJson.comment ?? rcJson.status}`);
    }

    const historicalRatings = new Map(
        rcJson.result.map(change => [change.handle, change.oldRating])
    );

    const contestants = [];
    for (const user of standingsJson.result.rows) {
        const handle = user.party.members[0]?.handle;
        if (!handle || !historicalRatings.has(handle)) {
            continue;
        }
        contestants.push({
            handle,
            points: user.points,
            penalty: user.penalty,
            rating: historicalRatings.get(handle)
        });
    }

    const payload = {
        contestId,
        contestName: standingsJson.result.contest.name,
        phase: standingsJson.result.contest.phase,
        participantCount: contestants.length,
        contestants
    };
    fs.writeFileSync(outPath, JSON.stringify(payload));
    return payload;
}

if (!fs.existsSync(DATA_PATH)) {
    console.log(`Fetching contest ${CONTEST_ID} from Codeforces API...`);
    await fetchAndSaveContestData(CONTEST_ID, DATA_PATH);
    console.log(`Saved contest data to ${DATA_PATH}`);
}

const data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
console.log(`Contest ${data.contestId}: ${data.contestName} (${data.phase})`);
console.log(`Participant count: ${data.participantCount}`);

const runs = [];
for (let i = 1; i <= 3; i++) {
    const contestants = data.contestants.map(
        c => new Contestant(c.handle, c.points, c.penalty, c.rating)
    );

    const start = performance.now();
    new RatingCalculator(contestants).calculateDeltas(true);
    const results = contestants.map(
        c => new PredictResult(c.handle, c.rating, c.delta, c.performance)
    );
    const elapsedMs = performance.now() - start;

    runs.push(elapsedMs);
    console.log(`Run ${i}: ${elapsedMs.toFixed(2)} ms (results: ${results.length})`);
}

const avg = runs.reduce((a, b) => a + b, 0) / runs.length;
console.log(`Average: ${avg.toFixed(2)} ms`);
