# Phase 0 Baseline Results

## Environment
- **Runtime:** Node.js `v20.11.1`
- **Load Generator:** `k6.exe v2.4.0 (commit/dd9395906d, go1.26.11, windows/amd64)`
- **Datastores:** Docker `mysql:8.0` (`127.0.0.1:3307`), Docker `redis:7-alpine` (`127.0.0.1:6380`)
- **Initial `ratingtable` seed:** `node backend/db/ru.js` (`997,718` users imported)
- **Target Contest (Load Test & Calc Benchmark):** `2000` — *Codeforces Round 966 (Div. 3)* (`FINISHED`, `17,530` participants in `contest.standings ∩ contest.ratingChanges`)
- **Recent Contest Verification:** `2292` — *Codeforces Round 1138 (Div. 3)* (`FINISHED`, `5,988` calculated rows, `200 OK`)

---

## 1. Rating Calculation Benchmark (`predict()` equivalent, excluding network & DB)

Script: `loadtest/bench_calc.js` (loads saved `loadtest/contest_2000_data.json` with `17,530` contestants, constructs fresh `Contestant` objects per run, and times `new RatingCalculator(contestants).calculateDeltas(true)` + `PredictResult` mapping).

| Run | Duration (ms) | Participant Count |
| --- | ---: | ---: |
| Run 1 | 104.51 | 17,530 |
| Run 2 | 85.65 | 17,530 |
| Run 3 | 101.48 | 17,530 |
| **Average** | **97.21** | **17,530** |

### Raw Command Output (`node loadtest/bench_calc.js`)
```text
Contest 2000: Codeforces Round 966 (Div. 3) (FINISHED)
Participant count: 17530
Run 1: 104.51 ms (results: 17530)
Run 2: 85.65 ms (results: 17530)
Run 3: 101.48 ms (results: 17530)
Average: 97.21 ms
```

---

## 2. k6 Load Test Summary (`loadtest/contest.js`)

All requests: `POST /contest` with `{ contestId: 2000, userList: <100 random handles from contest 2000> }`.

| Scenario | Config | Total Requests | Accepted (200) | Error Rate | p50 (all / succeeded) | p95 (all / succeeded) | p99 (all / succeeded) | Full Calculations (`Inserting batch 1...`) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **COLD** | 1000 VUs, 1 iter/VU, empty cache | 1000 | 459 | 54.10% (541/1000) | 0s / 13.77s | 14.08s / 14.13s | 14.15s / 14.16s | 1 |
| **STALE** | 1000 VUs, 1 iter/VU, `is_final=0`, `updated_at` -10m | 1000 | 447 | 55.30% (553/1000) | 0s / 11.68s | 12.04s / 12.12s | 12.15s / 12.19s | 1 |
| **WARM** | 200 VUs, 30s constant, cached `is_final=1` | 4454 | 4454 | 0.00% (0/4454) | 1.34s / 1.34s | 1.62s / 1.62s | 1.72s / 1.72s | 0 |

### Observations
1. **COLD & STALE connection refusals (54.10% / 55.30% errors):** Node's default TCP accept backlog (511) fills when 1000 VUs open connections simultaneously while accepted requests stay blocked in `waitForContestLock` (1s Redis polling loop waiting on `pushContestData`), causing Windows to reject ~54–55% of concurrent connections with `connectex: No connection could be made because the target machine actively refused it.`
2. **WARM 1.34s median latency:** Even with cached data (`is_final = 1`), `contestNeedsRefresh` executes `SELECT MAX(updated_at), MIN(is_final) FROM contest_results WHERE contest_id = 2000` over all 17,530 rows on every request across MySQL's default 10-connection pool.

---

## 3. Raw Command Outputs

### Scenario A: COLD (`k6.exe run -e SCENARIO=cold loadtest/contest.js`)

Server log counts during run:
```text
COLD log lines: 936
COLD Request Received: 459
COLD Response Sent: 459
COLD Inserting batch 1: 1
```

k6 output (repetitive `Request Failed` warnings elided; summary verbatim):
```text
     execution: local
        script: loadtest/contest.js
        output: -

     scenarios: (100.00%) 1 scenario, 1000 max VUs, 5m30s max duration (incl. graceful stop):
              * cold: 1 iterations for each of 1000 VUs (maxDuration: 5m0s, gracefulStop: 30s)

time="2026-12-05T12:28:01+05:30" level=warning msg="Request Failed" error="Post \"http://127.0.0.1:3000/contest\": dial tcp 127.0.0.1:3000: connectex: No connection could be made because the target machine actively refused it."
... (541 total connection-refused Request Failed warnings)

  █ TOTAL RESULTS 

    checks_total.......: 1000   69.57442/s
    checks_succeeded...: 45.90% 459 out of 1000
    checks_failed......: 54.10% 541 out of 1000

    ✗ status is 200 or 202
      ↳  45% — ✓ 459 / ✗ 541

    HTTP
    http_req_duration..............: avg=6.23s  min=0s     med=0s       max=14.17s p(90)=14s    p(95)=14.08s p(99)=14.15s
      { expected_response:true }...: avg=13.59s min=10.17s med=13.77s   max=14.17s p(90)=14.09s p(95)=14.13s p(99)=14.16s
    http_req_failed................: 54.10% 541 out of 1000
    http_reqs......................: 1000   69.57442/s

    EXECUTION
    iteration_duration.............: avg=6.32s  min=5.55ms med=253.68ms max=14.34s p(90)=14.06s p(95)=14.15s p(99)=14.23s
    iterations.....................: 1000   69.57442/s
    vus............................: 217    min=217         max=459 
    vus_max........................: 1000   min=1000        max=1000

    NETWORK
    data_received..................: 8.5 MB 593 kB/s
    data_sent......................: 683 kB 48 kB/s

running (0m14.4s), 0000/1000 VUs, 1000 complete and 0 interrupted iterations
cold ✓ [ 100% ] 1000 VUs  0m14.4s/5m0s  1000/1000 iters, 1 per VU
```

### Scenario B: STALE (`k6.exe run -e SCENARIO=stale loadtest/contest.js`)

DB preparation & server log counts during run:
```text
rows_2000	min_f	max_f	max_upd	db_now
17530	0	0	2026-12-05 06:48:40	2026-12-05 06:58:40

STALE log lines: 912
STALE Request Received: 447
STALE Response Sent: 447
STALE Inserting batch 1: 1
```

k6 output (repetitive `Request Failed` warnings elided; summary verbatim):
```text
     execution: local
        script: loadtest/contest.js
        output: -

     scenarios: (100.00%) 1 scenario, 1000 max VUs, 5m30s max duration (incl. graceful stop):
              * stale: 1 iterations for each of 1000 VUs (maxDuration: 5m0s, gracefulStop: 30s)

time="2026-12-05T12:29:11+05:30" level=warning msg="Request Failed" error="Post \"http://127.0.0.1:3000/contest\": dial tcp 127.0.0.1:3000: connectex: No connection could be made because the target machine actively refused it."
... (553 total connection-refused Request Failed warnings)

  █ TOTAL RESULTS 

    checks_total.......: 1000   81.359705/s
    checks_succeeded...: 44.70% 447 out of 1000
    checks_failed......: 55.30% 553 out of 1000

    ✗ status is 200 or 202
      ↳  44% — ✓ 447 / ✗ 553

    HTTP
    http_req_duration..............: avg=5s    min=0s     med=0s      max=12.2s  p(90)=11.92s p(95)=12.04s p(99)=12.15s
      { expected_response:true }...: avg=11.2s min=8.57s  med=11.68s  max=12.2s  p(90)=12.06s p(95)=12.12s p(99)=12.19s
    http_req_failed................: 55.30% 553 out of 1000
    http_reqs......................: 1000   81.359705/s

    EXECUTION
    iteration_duration.............: avg=5.07s min=2.26ms med=141.2ms max=12.27s p(90)=12.04s p(95)=12.13s p(99)=12.23s
    iterations.....................: 1000   81.359705/s
    vus............................: 197    min=197         max=447 
    vus_max........................: 1000   min=1000        max=1000

    NETWORK
    data_received..................: 8.3 MB 676 kB/s
    data_sent......................: 666 kB 54 kB/s

running (0m12.3s), 0000/1000 VUs, 1000 complete and 0 interrupted iterations
stale ✓ [ 100% ] 1000 VUs  0m12.3s/5m0s  1000/1000 iters, 1 per VU
```

### Scenario C: WARM (`k6.exe run -e SCENARIO=warm loadtest/contest.js`)

Server log counts during run:
```text
WARM total log lines: 8908
WARM Request Received: 4454
WARM Response Sent: 4454
WARM Inserting batch 1: 0
WARM Errors: 0
```

k6 output (verbatim):
```text
     execution: local
        script: loadtest/contest.js
        output: -

     scenarios: (100.00%) 1 scenario, 200 max VUs, 1m0s max duration (incl. graceful stop):
              * warm: 200 looping VUs for 30s (gracefulStop: 30s)

  █ TOTAL RESULTS 

    checks_total.......: 4454    143.89897/s
    checks_succeeded...: 100.00% 4454 out of 4454
    checks_failed......: 0.00%   0 out of 4454

    ✓ status is 200 or 202

    HTTP
    http_req_duration..............: avg=1.37s min=239.22ms med=1.34s max=1.82s p(90)=1.56s p(95)=1.62s p(99)=1.72s
      { expected_response:true }...: avg=1.37s min=239.22ms med=1.34s max=1.82s p(90)=1.56s p(95)=1.62s p(99)=1.72s
    http_req_failed................: 0.00%  0 out of 4454
    http_reqs......................: 4454   143.89897/s

    EXECUTION
    iteration_duration.............: avg=1.37s min=246.57ms med=1.34s max=1.83s p(90)=1.56s p(95)=1.62s p(99)=1.72s
    iterations.....................: 4454   143.89897/s
    vus............................: 200    min=200       max=200
    vus_max........................: 200    min=200       max=200

    NETWORK
    data_received..................: 83 MB  2.7 MB/s
    data_sent......................: 6.6 MB 214 kB/s

running (0m31.0s), 000/200 VUs, 4454 complete and 0 interrupted iterations
warm ✓ [ 100% ] 200 VUs  30s
```
