# Phase 2 Load Test Results (Contest Metadata Table)

## Environment & Settings
- **Runtime:** Node.js `v20.11.1`
- **Load Generator:** `k6.exe v2.4.0 (commit/dd9395906d, go1.26.11, windows/amd64)`
- **Datastores:** Docker `mysql:8.0` (`127.0.0.1:3307`), Docker `redis:7-alpine` (`127.0.0.1:6380`)
- **Backend Env Override:** `RATE_LIMIT_MAX=1000000` (so per-IP rate limiting does not throttle the benchmark)
- **Script & Target:** Identical `loadtest/contest.js` against `contestId = 2000` (*Codeforces Round 966 (Div. 3)*, 100 random handles per request)

---

## 1. Comparison vs Phase 0 Baseline (`loadtest/baseline.md`)

| Scenario | Metric | Phase 0 Baseline | Phase 2 | Change |
| --- | --- | ---: | ---: | --- |
| **WARM** (200 VUs, 30s) | Total Requests | 4,454 (143.90/s) | 9,470 (310.74/s) | +112.6% reqs (+115.9% RPS) |
| **WARM** (200 VUs, 30s) | Error Rate | 0.00% (0/4454) | 0.00% (0/9470) | Unchanged (0%) |
| **WARM** (200 VUs, 30s) | `p50` (med) | 1.34s | 617.55ms | -53.9% |
| **WARM** (200 VUs, 30s) | `p95` | 1.62s | 820.24ms | -49.4% |
| **WARM** (200 VUs, 30s) | `p99` | 1.72s | 983.42ms | -42.8% |
| **WARM** (200 VUs, 30s) | Full Calculations | 0 | 0 | Unchanged |
| **COLD** (1000 VUs, 1 iter) | Total / Succeeded | 1,000 / 459 | 1,000 / 442 | -17 accepted |
| **COLD** (1000 VUs, 1 iter) | Error Rate (`connectex` refused) | 54.10% (541/1000) | 55.80% (558/1000) | +1.70 pp (blocking lock still present) |
| **COLD** (1000 VUs, 1 iter) | `p50` (all / succeeded) | 0s / 13.77s | 0s / 10.35s | Succeeded -24.8% |
| **COLD** (1000 VUs, 1 iter) | `p95` (all / succeeded) | 14.08s / 14.13s | 10.68s / 10.74s | Succeeded -24.0% |
| **COLD** (1000 VUs, 1 iter) | `p99` (all / succeeded) | 14.15s / 14.16s | 10.77s / 10.77s | Succeeded -23.9% |
| **COLD** (1000 VUs, 1 iter) | Full Calculations | 1 | 1 | Unchanged |
| **STALE** (1000 VUs, 1 iter) | Total / Succeeded | 1,000 / 447 | 1,000 / 391 | -56 accepted |
| **STALE** (1000 VUs, 1 iter) | Error Rate (`connectex` refused) | 55.30% (553/1000) | 60.90% (609/1000) | +5.60 pp (blocking lock still present) |
| **STALE** (1000 VUs, 1 iter) | `p50` (all / succeeded) | 0s / 11.68s | 0s / 9.09s | Succeeded -22.2% |
| **STALE** (1000 VUs, 1 iter) | `p95` (all / succeeded) | 12.04s / 12.12s | 9.87s / 9.91s | Succeeded -18.2% |
| **STALE** (1000 VUs, 1 iter) | `p99` (all / succeeded) | 12.15s / 12.19s | 9.98s / 9.98s | Succeeded -18.1% |
| **STALE** (1000 VUs, 1 iter) | Full Calculations | 1 | 1 | Unchanged |

### Notes
1. **WARM improvement:** Replacing `SELECT MAX(updated_at), MIN(is_final) FROM contest_results WHERE contest_id = ?` (17,530 rows) with a single PK lookup on `contests(contest_id)` more than doubled WARM throughput (`143.90/s` -> `310.74/s`) and cut `p50`/`p95`/`p99` by ~43–54%.
2. **COLD & STALE:** Accepted requests drained faster after the lock released (`13.77s` -> `10.35s` COLD `p50`; `11.68s` -> `9.09s` STALE `p50`), while ~56–61% TCP connection refusals persist because blocking `waitForContestLock` is still active until Phase 3.

---

## 2. Raw Command Outputs

### Scenario A: WARM (`k6.exe run -e SCENARIO=warm loadtest/contest.js`)

Server log counts during run:
```text
WARM Request Received: 9470
WARM Response Sent: 9470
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

    checks_total.......: 9470    310.739372/s
    checks_succeeded...: 100.00% 9470 out of 9470
    checks_failed......: 0.00%   0 out of 9470

    ✓ status is 200 or 202

    HTTP
    http_req_duration..............: avg=637.27ms min=458.34ms med=617.55ms max=1.21s p(90)=730.43ms p(95)=820.24ms p(99)=983.42ms
      { expected_response:true }...: avg=637.27ms min=458.34ms med=617.55ms max=1.21s p(90)=730.43ms p(95)=820.24ms p(99)=983.42ms
    http_req_failed................: 0.00%  0 out of 9470
    http_reqs......................: 9470   310.739372/s

    EXECUTION
    iteration_duration.............: avg=638.24ms min=466.69ms med=618.29ms max=1.22s p(90)=731.57ms p(95)=821.34ms p(99)=984.52ms
    iterations.....................: 9470   310.739372/s
    vus............................: 200    min=200       max=200
    vus_max........................: 200    min=200       max=200

    NETWORK
    data_received..................: 173 MB 5.7 MB/s
    data_sent......................: 14 MB  462 kB/s

running (0m30.5s), 000/200 VUs, 9470 complete and 0 interrupted iterations
warm ✓ [ 100% ] 200 VUs  30s
```

### Scenario B: COLD (`k6.exe run -e SCENARIO=cold loadtest/contest.js`)

DB preparation & server log counts during run:
```text
contests_2000	results_2000
0	0

COLD Request Received: 442
COLD Response Sent: 442
COLD Inserting batch 1: 1
```

k6 output (repetitive `Request Failed` warnings elided; summary verbatim):
```text
     execution: local
        script: loadtest/contest.js
        output: -

     scenarios: (100.00%) 1 scenario, 1000 max VUs, 5m30s max duration (incl. graceful stop):
              * cold: 1 iterations for each of 1000 VUs (maxDuration: 5m0s, gracefulStop: 30s)

time="2026-12-05T14:19:06+05:30" level=warning msg="Request Failed" error="Post \"http://127.0.0.1:3000/contest\": dial tcp 127.0.0.1:3000: connectex: No connection could be made because the target machine actively refused it."
... (558 total connection-refused Request Failed warnings)

  █ TOTAL RESULTS 

    checks_total.......: 1000   90.876489/s
    checks_succeeded...: 44.20% 442 out of 1000
    checks_failed......: 55.80% 558 out of 1000

    ✗ status is 200 or 202
      ↳  44% — ✓ 442 / ✗ 558

    HTTP
    http_req_duration..............: avg=4.57s  min=0s     med=0s      max=10.78s p(90)=10.58s p(95)=10.68s p(99)=10.77s
      { expected_response:true }...: avg=10.34s min=9.2s   med=10.35s  max=10.78s p(90)=10.69s p(95)=10.74s p(99)=10.77s
    http_req_failed................: 55.80% 558 out of 1000
    http_reqs......................: 1000   90.876489/s

    EXECUTION
    iteration_duration.............: avg=4.61s  min=1.07ms med=90.75ms max=10.85s p(90)=10.6s  p(95)=10.72s p(99)=10.81s
    iterations.....................: 1000   90.876489/s
    vus............................: 64     min=64          max=442 
    vus_max........................: 1000   min=1000        max=1000

    NETWORK
    data_received..................: 8.1 MB 735 kB/s
    data_sent......................: 658 kB 60 kB/s

running (0m11.0s), 0000/1000 VUs, 1000 complete and 0 interrupted iterations
cold ✓ [ 100% ] 1000 VUs  0m11.0s/5m0s  1000/1000 iters, 1 per VU
```

### Scenario C: STALE (`k6.exe run -e SCENARIO=stale loadtest/contest.js`)

DB preparation & server log counts during run:
```text
contest_id	phase	is_final	refreshed_at	status	db_now
2000	FINISHED	0	2026-12-05 08:39:59	idle	2026-12-05 08:49:59

STALE Request Received: 391
STALE Response Sent: 391
STALE Inserting batch 1: 1
```

k6 output (repetitive `Request Failed` warnings elided; summary verbatim):
```text
     execution: local
        script: loadtest/contest.js
        output: -

     scenarios: (100.00%) 1 scenario, 1000 max VUs, 5m30s max duration (incl. graceful stop):
              * stale: 1 iterations for each of 1000 VUs (maxDuration: 5m0s, gracefulStop: 30s)

time="2026-12-05T14:20:16+05:30" level=warning msg="Request Failed" error="Post \"http://127.0.0.1:3000/contest\": dial tcp 127.0.0.1:3000: connectex: No connection could be made because the target machine actively refused it."
... (609 total connection-refused Request Failed warnings)

  █ TOTAL RESULTS 

    checks_total.......: 1000   98.973693/s
    checks_succeeded...: 39.10% 391 out of 1000
    checks_failed......: 60.90% 609 out of 1000

    ✗ status is 200 or 202
      ↳  39% — ✓ 391 / ✗ 609

    HTTP
    http_req_duration..............: avg=3.64s min=0s     med=0s      max=9.99s  p(90)=9.79s p(95)=9.87s p(99)=9.98s
      { expected_response:true }...: avg=9.32s min=8.42s  med=9.09s   max=9.99s  p(90)=9.89s p(95)=9.91s p(99)=9.98s
    http_req_failed................: 60.90% 609 out of 1000
    http_reqs......................: 1000   98.973693/s

    EXECUTION
    iteration_duration.............: avg=3.67s min=1.66ms med=17.91ms max=10.05s p(90)=9.85s p(95)=9.95s p(99)=10s  
    iterations.....................: 1000   98.973693/s
    vus............................: 109    min=109         max=391 
    vus_max........................: 1000   min=1000        max=1000

    NETWORK
    data_received..................: 7.2 MB 708 kB/s
    data_sent......................: 582 kB 58 kB/s

running (0m10.1s), 0000/1000 VUs, 1000 complete and 0 interrupted iterations
stale ✓ [ 100% ] 1000 VUs  0m10.1s/5m0s  1000/1000 iters, 1 per VU
```
