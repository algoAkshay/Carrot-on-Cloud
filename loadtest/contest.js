import http from "k6/http";
import { check } from "k6";
import { SharedArray } from "k6/data";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3000";
const CONTEST_ID = Number(__ENV.CONTEST_ID || 2000);
const HANDLE_COUNT = 100;

const handles = new SharedArray("handles_2000", function () {
    return JSON.parse(open("./handles_2000.json"));
});

const ALL_SCENARIOS = {
    cold: {
        executor: "per-vu-iterations",
        vus: 1000,
        iterations: 1,
        maxDuration: "5m",
    },
    stale: {
        executor: "per-vu-iterations",
        vus: 1000,
        iterations: 1,
        maxDuration: "5m",
    },
    warm: {
        executor: "constant-vus",
        vus: 200,
        duration: "30s",
    },
};

const selectedScenario = __ENV.SCENARIO;

export const options = {
    scenarios: selectedScenario && ALL_SCENARIOS[selectedScenario]
        ? { [selectedScenario]: ALL_SCENARIOS[selectedScenario] }
        : ALL_SCENARIOS,
    summaryTrendStats: ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"],
};

function pickRandomHandles(all, count) {
    const picked = new Set();
    while (picked.size < count) {
        picked.add(all[Math.floor(Math.random() * all.length)]);
    }
    return Array.from(picked);
}

export default function () {
    const userList = pickRandomHandles(handles, HANDLE_COUNT);
    const payload = JSON.stringify({
        contestId: CONTEST_ID,
        userList,
    });

    const res = http.post(`${BASE_URL}/contest`, payload, {
        headers: { "Content-Type": "application/json" },
        timeout: "60s",
    });

    check(res, {
        "status is 200 or 202": (r) => r.status === 200 || r.status === 202,
    });
}
