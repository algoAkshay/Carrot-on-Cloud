# Phase 2.5 MySQL Pool Size Experiment (`DB_POOL_SIZE`)

## Experiment Setup
- **Scenario:** `WARM` (`200` constant VUs for `30s`, `loadtest/contest.js`, `contestId = 2000`, `100` random handles per request)
- **Env:** `RATE_LIMIT_MAX=1000000`, `DB_POOL_SIZE` varied across `10`, `20`, `30` (fresh server restart per setting)
- **Datastores:** Docker `mysql:8.0` (`127.0.0.1:3307`), Docker `redis:7-alpine` (`127.0.0.1:6380`)
- **Rule 3 Check (`DB_POOL_SIZE=10`):** `status=200, count=100, mismatches=0`

---

## Measured Results (`WARM` Scenario)

| `DB_POOL_SIZE` | Total Requests | Requests/s | Error Rate | `p50` (med) | `p95` | `p99` |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **10** | 9,255 | 302.71/s | 0.00% | 627.62ms | 956.47ms | 1.06s |
| **20** | 8,639 | 284.13/s | 0.00% | 660.35ms | 944.38ms | 1.26s |
| **30** | 7,851 | 258.41/s | 0.00% | 706.97ms | 1.27s | 1.51s |

---

## Recommendation
Keep **`DB_POOL_SIZE = 10`** as the default.

On the measured workload (`WARM`, 200 concurrent VUs after Phase 2's PK lookup on `contests`), `DB_POOL_SIZE = 10` achieved the highest throughput (`302.71 req/s`), lowest median latency (`627.62ms`), and lowest `p99` tail latency (`1.06s`). Raising the pool size to `20` and `30` degraded throughput by `-6.1%` and `-14.6%` respectively and increased `p99` latency to `1.26s` and `1.51s`, indicating that extra concurrent MySQL connections add contention rather than parallelism on this host.

---

## Raw Command Outputs

### `DB_POOL_SIZE=10`
```text
Rule 3 check: status=200, count=100, mismatches=0

     scenarios: (100.00%) 1 scenario, 200 max VUs, 1m0s max duration (incl. graceful stop):
              * warm: 200 looping VUs for 30s (gracefulStop: 30s)

  █ TOTAL RESULTS 

    checks_total.......: 9255    302.710579/s
    checks_succeeded...: 100.00% 9255 out of 9255
    checks_failed......: 0.00%   0 out of 9255

    ✓ status is 200 or 202

    HTTP
    http_req_duration..............: avg=652.98ms min=161.42ms med=627.62ms max=1.17s p(90)=814.73ms p(95)=956.47ms p(99)=1.06s
      { expected_response:true }...: avg=652.98ms min=161.42ms med=627.62ms max=1.17s p(90)=814.73ms p(95)=956.47ms p(99)=1.06s
    http_req_failed................: 0.00%  0 out of 9255
    http_reqs......................: 9255   302.710579/s

    EXECUTION
    iteration_duration.............: avg=654.24ms min=169.67ms med=628.52ms max=1.26s p(90)=816.08ms p(95)=957.98ms p(99)=1.07s
    iterations.....................: 9255   302.710579/s
    vus............................: 200    min=200       max=200
    vus_max........................: 200    min=200       max=200

    NETWORK
    data_received..................: 169 MB 5.5 MB/s
    data_sent......................: 14 MB  451 kB/s

running (0m30.6s), 000/200 VUs, 9255 complete and 0 interrupted iterations
warm ✓ [ 100% ] 200 VUs  30s
```

### `DB_POOL_SIZE=20`
```text
     scenarios: (100.00%) 1 scenario, 200 max VUs, 1m0s max duration (incl. graceful stop):
              * warm: 200 looping VUs for 30s (gracefulStop: 30s)

  █ TOTAL RESULTS 

    checks_total.......: 8639    284.131111/s
    checks_succeeded...: 100.00% 8639 out of 8639
    checks_failed......: 0.00%   0 out of 8639

    ✓ status is 200 or 202

    HTTP
    http_req_duration..............: avg=697.7ms  min=404.69ms med=660.35ms max=1.68s p(90)=894.25ms p(95)=944.38ms p(99)=1.26s
      { expected_response:true }...: avg=697.7ms  min=404.69ms med=660.35ms max=1.68s p(90)=894.25ms p(95)=944.38ms p(99)=1.26s
    http_req_failed................: 0.00%  0 out of 8639
    http_reqs......................: 8639   284.131111/s

    EXECUTION
    iteration_duration.............: avg=698.87ms min=405.47ms med=661.32ms max=1.68s p(90)=895.16ms p(95)=945.48ms p(99)=1.27s
    iterations.....................: 8639   284.131111/s
    vus............................: 200    min=200       max=200
    vus_max........................: 200    min=200       max=200

    NETWORK
    data_received..................: 158 MB 5.2 MB/s
    data_sent......................: 13 MB  423 kB/s

running (0m30.4s), 000/200 VUs, 8639 complete and 0 interrupted iterations
warm ✓ [ 100% ] 200 VUs  30s
```

### `DB_POOL_SIZE=30`
```text
     scenarios: (100.00%) 1 scenario, 200 max VUs, 1m0s max duration (incl. graceful stop):
              * warm: 200 looping VUs for 30s (gracefulStop: 30s)

  █ TOTAL RESULTS 

    checks_total.......: 7851    258.40909/s
    checks_succeeded...: 100.00% 7851 out of 7851
    checks_failed......: 0.00%   0 out of 7851

    ✓ status is 200 or 202

    HTTP
    http_req_duration..............: avg=767.71ms min=353.42ms med=706.97ms max=1.61s p(90)=1.07s p(95)=1.27s p(99)=1.51s
      { expected_response:true }...: avg=767.71ms min=353.42ms med=706.97ms max=1.61s p(90)=1.07s p(95)=1.27s p(99)=1.51s
    http_req_failed................: 0.00%  0 out of 7851
    http_reqs......................: 7851   258.40909/s

    EXECUTION
    iteration_duration.............: avg=768.9ms  min=353.93ms med=707.88ms max=1.62s p(90)=1.08s p(95)=1.27s p(99)=1.51s
    iterations.....................: 7851   258.40909/s
    vus............................: 200    min=200       max=200
    vus_max........................: 200    min=200       max=200

    NETWORK
    data_received..................: 144 MB 4.7 MB/s
    data_sent......................: 12 MB  385 kB/s

running (0m30.4s), 000/200 VUs, 7851 complete and 0 interrupted iterations
warm ✓ [ 100% ] 200 VUs  30s
```
