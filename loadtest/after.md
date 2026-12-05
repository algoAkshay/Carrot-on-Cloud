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
| **WARM** (200 VUs, 30s) | Total Requests (`200` served) | 4,454 (143.90/s) | 9,470 (310.74/s) | 5,778 (186.86/s) |
| **WARM** (200 VUs, 30s) | Error Rate | 0.00% | 0.00% | 0.00% |
| **WARM** (200 VUs, 30s) | `p50` (med) | 1.34s | 617.55ms | 1.02s |
| **WARM** (200 VUs, 30s) | `p95` | 1.62s | 820.24ms | 1.3s |
| **WARM** (200 VUs, 30s) | `p99` | 1.72s | 983.42ms | 1.35s |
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

### Phase 4 `WARM`
```text
Phase 4 Rule 3 check: status=200, count=100, mismatches=0
Phase 4 WARM server logs -> Request Received: 5778, Response Sent: 5779, Inserting batch 1: 0

     scenarios: (100.00%) 1 scenario, 200 max VUs, 1m0s max duration (incl. graceful stop):
              * warm: 200 looping VUs for 30s (gracefulStop: 30s)

  █ TOTAL RESULTS 

    checks_total.......: 5778    186.855396/s
    checks_succeeded...: 100.00% 5778 out of 5778
    checks_failed......: 0.00%   0 out of 5778

    ✓ status is 200 or 202

    CUSTOM
    status_200.....................: 5778   186.855396/s

    HTTP
    http_req_duration..............: avg=1.05s min=556.86ms med=1.02s max=1.39s p(90)=1.24s p(95)=1.3s p(99)=1.35s
      { expected_response:true }...: avg=1.05s min=556.86ms med=1.02s max=1.39s p(90)=1.24s p(95)=1.3s p(99)=1.35s
    http_req_failed................: 0.00%  0 out of 5778
    http_reqs......................: 5778   186.855396/s

    EXECUTION
    iteration_duration.............: avg=1.05s min=581.08ms med=1.03s max=1.4s  p(90)=1.24s p(95)=1.3s p(99)=1.36s
    iterations.....................: 5778   186.855396/s
    vus............................: 200    min=200       max=200
    vus_max........................: 200    min=200       max=200

    NETWORK
    data_received..................: 106 MB 3.4 MB/s
    data_sent......................: 8.6 MB 278 kB/s

running (0m30.9s), 000/200 VUs, 5778 complete and 0 interrupted iterations
warm ✓ [ 100% ] 200 VUs  30s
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
