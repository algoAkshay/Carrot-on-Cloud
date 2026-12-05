# Phase 4 After Numbers

## Environment & Settings
- **Runtime:** Node.js `v20.11.1`
- **Load Generator:** `k6.exe v2.4.0 (commit/dd9395906d, go1.26.11, windows/amd64)`
- **Datastores:** Docker `mysql:8.0` (`127.0.0.1:3307`), Docker `redis:7-alpine` (`127.0.0.1:6380`)
- **Backend Env:** `DB_POOL_SIZE=10` (same as baseline), `RATE_LIMIT_MAX=1000000`
- **Script & Target:** `loadtest/contest.js` against `contestId = 2000` (*Codeforces Round 966 (Div. 3)*, 100 random handles per request)
- **Rule 3 Check:** `status=200, count=100, mismatches=0`; unhandled promise rejections: `0`

---

## 1. Before / After Comparison (`COLD`, `STALE`, `WARM`)

| Scenario | Metric | Phase 0 Baseline | Phase 2 | Phase 4 |
| --- | --- | ---: | ---: | ---: |
| **WARM** (200 VUs, 30s) | Total Requests (`200` served) | 4,454 (143.90/s) | 9,470 (310.74/s) | 5,264 (168.82/s) |
| **WARM** (200 VUs, 30s) | Error Rate | 0.00% | 0.00% | 0.00% |
| **WARM** (200 VUs, 30s) | `p50` (med) | 1.34s | 617.55ms | 1.07s |
| **WARM** (200 VUs, 30s) | `p95` | 1.62s | 820.24ms | 1.77s |
| **WARM** (200 VUs, 30s) | `p99` | 1.72s | 983.42ms | 1.99s |
| **WARM** (200 VUs, 30s) | Full Calculations | 0 | 0 | 0 |
| **COLD** (1000 VUs, 1 iter) | `200` (data served) / `202` (accepted) / `503` / Conn Err | 459 / 0 / 0 / 541 | 442 / 0 / 0 / 558 | 0 / 449 / 0 / 551 |
| **COLD** (1000 VUs, 1 iter) | Error Rate (`connectex` refused) | 54.10% (541/1000) | 55.80% (558/1000) | 55.10% (551/1000) |
| **COLD** (1000 VUs, 1 iter) | `p50` (all / accepted) | 0s / 13.77s | 0s / 10.35s | 0s / 983.06ms |
| **COLD** (1000 VUs, 1 iter) | `p95` (all / accepted) | 14.08s / 14.13s | 10.68s / 10.74s | 1.1s / 1.13s |
| **COLD** (1000 VUs, 1 iter) | `p99` (all / accepted) | 14.15s / 14.16s | 10.77s / 10.77s | 1.16s / 1.17s |
| **COLD** (1000 VUs, 1 iter) | Full Calculations | 1 | 1 | 1 |
| **STALE** (1000 VUs, 1 iter) | `200` (data served) / `503` / Conn Err | 447 / 0 / 553 | 391 / 0 / 609 | 378 / 0 / 622 |
| **STALE** (1000 VUs, 1 iter) | Error Rate (`connectex` refused) | 55.30% (553/1000) | 60.90% (609/1000) | 62.20% (622/1000) |
| **STALE** (1000 VUs, 1 iter) | `p50` (all / ok) | 0s / 11.68s | 0s / 9.09s | 0s / 1.37s |
| **STALE** (1000 VUs, 1 iter) | `p95` (all / ok) | 12.04s / 12.12s | 9.87s / 9.91s | 1.66s / 1.73s |
| **STALE** (1000 VUs, 1 iter) | `p99` (all / ok) | 12.15s / 12.19s | 9.98s / 9.98s | 1.75s / 1.77s |
| **STALE** (1000 VUs, 1 iter) | Full Calculations | 1 | 1 | 1 |

---

## 2. `burst10s` Before / After (100 req/s over 10s on STALE contest)

| Metric | Baseline (`cc59c3b`) | Phase 4 (`435e02d`) | Change |
| --- | ---: | ---: | --- |
| Target Requests | 1,000 | 1,000 | — |
| Completed Requests (`http_reqs`) | 597 | 1,000 | +403 served |
| Dropped Iterations (VU exhaustion) | 404 | 0 | Eliminated |
| `200` (data served) | 597 | 1,000 (`stale: true`) | +67.5% |
| `202` (accepted) | 0 | 0 | — |
| `503` | 0 | 0 | — |
| Connection Errors | 0 | 0 | — |
| `p50` (med) | 12.28s | 16.87ms | -99.86% (~728x faster) |
| `p95` | 16.87s | 192.37ms | -98.86% |
| `p99` | 16.95s | 302.82ms | -98.21% (~56x faster) |
| Max Latency | 16.99s | 351.12ms | -97.93% |
| Full Calculations (`Inserting batch 1...`) | 1 | 1 | Same single-flight calc |

### Observations
1. **COLD & STALE accepted latency:** Accepted request `p50` dropped from `13.77s` -> `983.06ms` (`COLD`, returning `202 { status: "computing" }`) and `11.68s` -> `1.37s` (`STALE`, returning `200 { data, stale: true }`). Note that in `COLD`, `449` responses were `202` (accepted, calculating — not data served) and `0` were `200`.
2. **1000-same-instant OS connection refusals:** Even with non-blocking request handlers, launching 1,000 simultaneous TCP connections to `127.0.0.1:3000` on one Windows laptop (running k6, Node, Docker MySQL, and Docker Redis on the same host) overflows the default OS/Node accept backlog (`511`), causing `551` (`COLD`) and `622` (`STALE`) `connectex` refusals. Under realistic paced traffic (`burst10s`, 100 req/s over 10s), Phase 4 achieves **0 connection errors, 0 dropped iterations, and 16.87ms median latency**, whereas the blocking baseline dropped `404` requests and stalled at `12.28s` median.
3. **WARM regression investigation:** The earlier Phase 4 `WARM` run ran on a clean `contests` row (`is_final = 1`, `status = 'idle'`, `0` calculations, `0` extra `node` processes); re-running earlier commit `589f43d` on the same machine reproduced the same shift (`6,162` reqs, `p50 = 958.63ms`), and profiling showed 94.35% of avg latency (`859.46ms` of `910.91ms`) is `mysql2` pool queue wait across two sequential DB queries on `DB_POOL_SIZE = 10` while Docker MySQL+wire execution averaged `47.57ms` under host load (`0` stale responses, `0` calculations).

---

## 3. Raw Command Outputs

### `burst10s` on Baseline Commit (`cc59c3b`)
```text
Baseline burst10s server logs -> Request Received: 597, Response Sent: 597, Inserting batch 1: 1

     scenarios: (100.00%) 1 scenario, 1000 max VUs, 40s max duration (incl. graceful stop):
              * burst10s: 100.00 iterations/s for 10s (maxVUs: 200-1000, gracefulStop: 30s)

  █ TOTAL RESULTS 

    checks_total.......: 597     33.802453/s
    checks_succeeded...: 100.00% 597 out of 597
    checks_failed......: 0.00%   0 out of 597

    ✓ status is 200 or 202

    CUSTOM
    status_200.....................: 597    33.802453/s

    HTTP
    http_req_duration..............: avg=12.23s min=2.37s med=12.28s max=16.99s p(90)=16.32s p(95)=16.87s p(99)=16.95s
      { expected_response:true }...: avg=12.23s min=2.37s med=12.28s max=16.99s p(90)=16.32s p(95)=16.87s p(99)=16.95s
    http_req_failed................: 0.00%  0 out of 597
    http_reqs......................: 597    33.802453/s

    EXECUTION
    dropped_iterations.............: 404    22.874692/s
    iteration_duration.............: avg=12.24s min=2.38s med=12.28s max=17s    p(90)=16.32s p(95)=16.87s p(99)=16.96s
    iterations.....................: 597    33.802453/s
    vus............................: 284    min=95       max=596
    vus_max........................: 598    min=200      max=598

    NETWORK
    data_received..................: 11 MB  615 kB/s
    data_sent......................: 888 kB 50 kB/s

running (17.7s), 0000/0598 VUs, 597 complete and 0 interrupted iterations
burst10s ✓ [ 100% ] 0000/0598 VUs  10s  100.00 iters/s
```

### Phase 4 `WARM` (3 Clean Verified Runs, Fresh-vs-Stale Check, & Fresh-Path Profile)

Three clean `WARM` runs on commit `1dc8cf5` (`contests` row for `2000` verified `is_final = 1`, `status = 'idle'`; `17,530` rows in `contest_results`; no other `carrot` Node processes; `Inserting batch 1: 0` in all 3 runs; Run 1 is the median):

| Run | Requests | Rate | Error Rate | `avg` | `min` | `p50` (med) | `p95` | `p99` | `max` | `data_received` | Calculations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Run 1 (Median)** | 5,264 | 168.819432/s | 0.00% | 1.15s | 639.97ms | 1.07s | 1.77s | 1.99s | 2.35s | 96 MB | 0 |
| **Run 2** | 5,796 | 189.815044/s | 0.00% | 1.04s | 197.09ms | 1.04s | 1.39s | 1.49s | 1.59s | 106 MB | 0 |
| **Run 3** | 4,879 | 159.276897/s | 0.00% | 1.23s | 308.32ms | 1.21s | 1.66s | 2.28s | 2.33s | 89 MB | 0 |

Fresh-array vs stale response check on unmodified `backend/master.js` (`5,868 / 5,868` fresh arrays, `0` stale responses, `0` calculations):
```text
  █ TOTAL RESULTS 

    checks_total.......: 5868    188.791889/s
    checks_succeeded...: 100.00% 5868 out of 5868
    checks_failed......: 0.00%   0 out of 5868

    ✓ status is 200 or 202

    CUSTOM
    fresh_array....................: 5868   188.791889/s
    status_200.....................: 5868   188.791889/s

    HTTP
    http_req_duration..............: avg=1.03s min=618.28ms med=994.13ms max=1.8s p(90)=1.31s p(95)=1.44s p(99)=1.77s
      { expected_response:true }...: avg=1.03s min=618.28ms med=994.13ms max=1.8s p(90)=1.31s p(95)=1.44s p(99)=1.77s
    http_req_failed................: 0.00%  0 out of 5868
    http_reqs......................: 5868   188.791889/s

    EXECUTION
    iteration_duration.............: avg=1.03s min=628.67ms med=995.69ms max=1.8s p(90)=1.31s p(95)=1.44s p(99)=1.77s
    iterations.....................: 5868   188.791889/s
    vus............................: 11     min=11        max=200
    vus_max........................: 200    min=200       max=200

    NETWORK
    data_received..................: 107 MB 3.5 MB/s
    data_sent......................: 8.7 MB 281 kB/s

running (0m31.1s), 000/200 VUs, 5868 complete and 0 interrupted iterations
warm ✓ [ 100% ] 200 VUs  30s

Inserting batch 1 count: 0
```

Fresh-path pool-wait vs query-exec profile (`profile_server.mjs`, `DB_POOL_SIZE = 10`, 200 VUs, 30s) and Phase 2.5 (`589f43d`) A/B check:
```json
{
  "reqCount": 6378,
  "handleCountSample": 100,
  "httpReqMs": { "count": 6378, "avg": 910.91, "min": 511.62, "p50": 851.11, "p95": 1291.08, "p99": 1915.89, "max": 2055.92 },
  "contestsWaitMs": { "count": 6378, "avg": 422.09, "min": 126.04, "p50": 395.94, "p95": 782.92, "p99": 1036.93, "max": 1730.1 },
  "contestsExecMs": { "count": 6378, "avg": 11.14, "min": 1.51, "p50": 6.94, "p95": 28.92, "p99": 40.97, "max": 126.25 },
  "contestsTotalMs": { "count": 6378, "avg": 433.23, "min": 133.36, "p50": 400.92, "p95": 797.69, "p99": 1043.84, "max": 1763.64 },
  "resultsWaitMs": { "count": 6378, "avg": 437.37, "min": 126.26, "p50": 409.39, "p95": 812.34, "p99": 1446.58, "max": 1728.18 },
  "resultsExecMs": { "count": 6378, "avg": 36.43, "min": 6.38, "p50": 34.41, "p95": 61.77, "p99": 107.61, "max": 346.86 },
  "resultsTotalMs": { "count": 6378, "avg": 473.8, "min": 144.75, "p50": 451.01, "p95": 849.53, "p99": 1515.31, "max": 1780.23 },
  "poolSamples": 61,
  "poolMaxConnections": 10,
  "poolAvgQueue": 173.4,
  "poolMaxQueue": 190
}
```
```text
=== A/B Test: Phase 2.5 (589f43d) with Phase 2.5 contest.js ===
    checks_total.......: 6162    200.961391/s
    http_req_duration..............: avg=981.5ms  min=45.18ms med=958.63ms max=1.75s p(90)=1.13s p(95)=1.22s p(99)=1.47s
    http_req_failed................: 0.00%  0 out of 6162
```

### Phase 4 `COLD`
```text
Phase 4 COLD server logs -> Request Received: 449, Response Sent: 449, Inserting batch 1: 1

     scenarios: (100.00%) 1 scenario, 1000 max VUs, 5m30s max duration (incl. graceful stop):
              * cold: 1 iterations for each of 1000 VUs (maxDuration: 5m0s, gracefulStop: 30s)

... (551 total connection-refused Request Failed warnings)

  █ TOTAL RESULTS 

    checks_total.......: 1000   584.686932/s
    checks_succeeded...: 44.90% 449 out of 1000
    checks_failed......: 55.10% 551 out of 1000

    ✗ status is 200 or 202
      ↳  44% — ✓ 449 / ✗ 551

    CUSTOM
    conn_errors....................: 551    322.1625/s
    status_202.....................: 449    262.524433/s

    HTTP
    http_req_duration..............: avg=403.06ms min=0s       med=0s       max=1.17s p(90)=1.04s p(95)=1.1s  p(99)=1.16s
      { expected_response:true }...: avg=897.68ms min=330.91ms med=983.06ms max=1.17s p(90)=1.1s  p(95)=1.13s p(99)=1.17s
    http_req_failed................: 55.10% 551 out of 1000
    http_reqs......................: 1000   584.686932/s

    EXECUTION
    iteration_duration.............: avg=604.08ms min=4.32ms   med=367.01ms max=1.58s p(90)=1.22s p(95)=1.3s  p(99)=1.44s
    iterations.....................: 1000   584.686932/s
    vus............................: 395    min=395         max=395 
    vus_max........................: 1000   min=1000        max=1000

    NETWORK
    data_received..................: 189 kB 110 kB/s
    data_sent......................: 668 kB 391 kB/s

running (0m01.7s), 0000/1000 VUs, 1000 complete and 0 interrupted iterations
cold ✓ [ 100% ] 1000 VUs  0m01.7s/5m0s  1000/1000 iters, 1 per VU
```

### Phase 4 `STALE`
```text
Phase 4 STALE server logs -> Request Received: 378, Response Sent: 378, Inserting batch 1: 1

     scenarios: (100.00%) 1 scenario, 1000 max VUs, 5m30s max duration (incl. graceful stop):
              * stale: 1 iterations for each of 1000 VUs (maxDuration: 5m0s, gracefulStop: 30s)

... (622 total connection-refused Request Failed warnings)

  █ TOTAL RESULTS 

    checks_total.......: 1000   473.090539/s
    checks_succeeded...: 37.79% 378 out of 1000
    checks_failed......: 62.20% 622 out of 1000

    ✗ status is 200 or 202
      ↳  37% — ✓ 378 / ✗ 622

    CUSTOM
    conn_errors....................: 622    294.262315/s
    status_200.....................: 378    178.828224/s

    HTTP
    http_req_duration..............: avg=503.96ms min=0s       med=0s      max=1.78s p(90)=1.61s p(95)=1.66s p(99)=1.75s
      { expected_response:true }...: avg=1.33s    min=288.39ms med=1.37s   max=1.78s p(90)=1.69s p(95)=1.73s p(99)=1.77s
    http_req_failed................: 62.20% 622 out of 1000
    http_reqs......................: 1000   473.090539/s

    EXECUTION
    iteration_duration.............: avg=556.91ms min=2.61ms   med=12.15ms max=1.89s p(90)=1.66s p(95)=1.75s p(99)=1.81s
    iterations.....................: 1000   473.090539/s
    vus............................: 144    min=144         max=367 
    vus_max........................: 1000   min=1000        max=1000

    NETWORK
    data_received..................: 6.9 MB 3.3 MB/s
    data_sent......................: 563 kB 266 kB/s

running (0m02.1s), 0000/1000 VUs, 1000 complete and 0 interrupted iterations
stale ✓ [ 100% ] 1000 VUs  0m02.1s/5m0s  1000/1000 iters, 1 per VU
```

### Phase 4 `burst10s`
```text
Phase 4 burst10s server logs -> Request Received: 1000, Response Sent: 1000, Inserting batch 1: 1

     scenarios: (100.00%) 1 scenario, 1000 max VUs, 40s max duration (incl. graceful stop):
              * burst10s: 100.00 iterations/s for 10s (maxVUs: 200-1000, gracefulStop: 30s)

  █ TOTAL RESULTS 

    checks_total.......: 1000    99.965979/s
    checks_succeeded...: 100.00% 1000 out of 1000
    checks_failed......: 0.00%   0 out of 1000

    ✓ status is 200 or 202

    CUSTOM
    status_200.....................: 1000   99.965979/s

    HTTP
    http_req_duration..............: avg=39.33ms min=7.53ms med=16.87ms max=351.12ms p(90)=86.79ms p(95)=192.37ms p(99)=302.82ms
      { expected_response:true }...: avg=39.33ms min=7.53ms med=16.87ms max=351.12ms p(90)=86.79ms p(95)=192.37ms p(99)=302.82ms
    http_req_failed................: 0.00%  0 out of 1000
    http_reqs......................: 1000   99.965979/s

    EXECUTION
    iteration_duration.............: avg=41.01ms min=8.08ms med=18.21ms max=353.72ms p(90)=91.28ms p(95)=196.48ms p(99)=303.96ms
    iterations.....................: 1000   99.965979/s
    vus............................: 1      min=1         max=36 
    vus_max........................: 200    min=200       max=200

    NETWORK
    data_received..................: 18 MB  1.8 MB/s
    data_sent......................: 1.5 MB 149 kB/s

running (10.0s), 0000/0200 VUs, 1000 complete and 0 interrupted iterations
burst10s ✓ [ 100% ] 0000/0200 VUs  10s  100.00 iters/s
```

---

## 4. Phase 6 Fair A/B Comparison (`WARM`, Same Session, Interleaved `A, B, C`)

### Test Setup & Verification
- **Order:** `A, B, C, A, B, C, A, B, C` (200 VUs, 30s constant, `contestId = 2000` finalized with `is_final = 1`, `status = 'idle'`, `17,530` rows in `contest_results`, `DB_POOL_SIZE = 10`, `RATE_LIMIT_MAX = 1000000`).
- **Versions:**
  - `A`: Phase 5 commit (`f090a9a`)
  - `B`: Phase 6 (`finalContests` in-process `Set`)
  - `C`: Phase 2.5 commit (`589f43d`)
- **Functional Verification:**
  - Rule 3 (`loadtest/reference_output.json`): `status = 200, count = 100, mismatches = 0`.
  - Query counter (`2000` finalized): request 1 ran `1` `contests` query; next `10` requests ran **`0`** additional `contests` queries (`11` `contest_results` queries total).
  - Query counter (`is_final = 0` on `2292`): `5 / 5` requests queried `contests` (`0` added to Set); `is_final = 1` with `refreshed_at = NULL`: `3 / 3` requests queried `contests` (`0` added to Set).

### Median Summary by Version

| Version | Median Run | Requests | RPS | `p50` (med) | `p95` | `p99` | Calculations |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **A (`f090a9a`, Phase 5)** | Run 1 | 8,719 | 285.21/s | 686.19ms | 853.52ms | 919.24ms | 0 |
| **B (Phase 6 `finalContests`)** | Run 2 | **10,137** | **333.39/s** | **575.06ms** | **770.85ms** | 934.76ms | 0 |
| **C (`589f43d`, Phase 2.5)** | Run 6 | 9,398 | 308.80/s | 621.87ms | 781.41ms | 945.68ms | 0 |

### All 9 Interleaved Runs

| Run | Version | Requests | RPS | Error Rate | `p50` (med) | `p95` | `p99` | Calculations |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | A (`f090a9a`) | 8,719 | 285.213583/s | 0.00% | 686.19ms | 853.52ms | 919.24ms | 0 |
| 2 | B (Phase 6) | 10,137 | 333.386134/s | 0.00% | 575.06ms | 770.85ms | 934.76ms | 0 |
| 3 | C (`589f43d`) | 9,600 | 315.813242/s | 0.00% | 609.64ms | 786.67ms | 908.44ms | 0 |
| 4 | A (`f090a9a`) | 8,312 | 273.238545/s | 0.00% | 697.68ms | 983.76ms | 1.04s | 0 |
| 5 | B (Phase 6) | 10,821 | 355.839503/s | 0.00% | 539.04ms | 663.96ms | 846.98ms | 0 |
| 6 | C (`589f43d`) | 9,398 | 308.795679/s | 0.00% | 621.87ms | 781.41ms | 945.68ms | 0 |
| 7 | A (`f090a9a`) | 9,521 | 311.913888/s | 0.00% | 620.7ms | 802.34ms | 903.18ms | 0 |
| 8 | B (Phase 6) | 10,011 | 329.722482/s | 0.00% | 585.18ms | 766.39ms | 926.34ms | 0 |
| 9 | C (`589f43d`) | 9,021 | 295.760507/s | 0.00% | 652.18ms | 844.33ms | 951.25ms | 0 |

### Raw Median k6 Outputs (Runs 1, 2, 6)

```text
==================== Run 1/9: A (Phase 5 f090a9a) — Median ====================
    checks_total.......: 8719    285.213583/s
    http_req_duration..............: avg=692.87ms min=444.12ms med=686.19ms max=1.01s p(90)=810.15ms p(95)=853.52ms p(99)=919.24ms
    http_req_failed................: 0.00%  0 out of 8719
    http_reqs......................: 8719   285.213583/s
    data_received..................: 160 MB 5.2 MB/s

==================== Run 2/9: B (Phase 6 cache) — Median ====================
    checks_total.......: 10137   333.386134/s
    http_req_duration..............: avg=594.22ms min=400.76ms med=575.06ms max=1.17s p(90)=718.33ms p(95)=770.85ms p(99)=934.76ms
    http_req_failed................: 0.00%  0 out of 10137
    http_reqs......................: 10137  333.386134/s
    data_received..................: 186 MB 6.1 MB/s

==================== Run 6/9: C (Phase 2.5 589f43d) — Median ====================
    checks_total.......: 9398    308.795679/s
    http_req_duration..............: avg=641.79ms min=403.13ms med=621.87ms max=1s    p(90)=733.22ms p(95)=781.41ms p(99)=945.68ms
    http_req_failed................: 0.00%  0 out of 9398
    http_reqs......................: 9398   308.795679/s
    data_received..................: 172 MB 5.7 MB/s
```
