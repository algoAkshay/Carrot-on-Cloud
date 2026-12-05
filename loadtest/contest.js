import http from "k6/http";
import { check } from "k6";
import { SharedArray } from "k6/data";
import { Counter } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3000";
const CONTEST_ID = Number(__ENV.CONTEST_ID || 2000);
const HANDLE_COUNT = 100;

const resp200 = new Counter("status_200");
const resp202 = new Counter("status_202");
const resp503 = new Counter("status_503");
const respConnErr = new Counter("conn_errors");
const respOtherErr = new Counter("other_errors");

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
    burst10s: {
        executor: "constant-arrival-rate",
        rate: 100,
        timeUnit: "1s",
        duration: "10s",
        preAllocatedVUs: 200,
        maxVUs: 1000,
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

    if (res.status === 200) {
        resp200.add(1);
    } else if (res.status === 202) {
        resp202.add(1);
    } else if (res.status === 503) {
        resp503.add(1);
    } else if (res.status === 0) {
        respConnErr.add(1);
    } else {
        respOtherErr.add(1);
    }

    check(res, {
        "status is 200 or 202": (r) => r.status === 200 || r.status === 202,
    });
}
