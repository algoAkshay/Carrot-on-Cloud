# Carrot on Cloud

Website and install guide: https://algoakshay.github.io/Carrot-on-Cloud-Site/

Carrot on Cloud moves Codeforces rating prediction off individual browsers into a shared Node.js backend backed by MySQL caching, Redis locking, and a Manifest V3 Chrome extension.

## Overview

Client-side rating predictors require every user opening a Codeforces standings page to fetch full standings data, download rated user lists, and compute predicted deltas locally on every page load or refresh. Carrot on Cloud computes predictions once per contest on a central Express API, persists rows in MySQL, and serves only the requested handles (up to 200 per request) to the Chrome extension. Concurrent traffic spikes are coordinated with a Redis distributed lock and non-blocking background refreshes so incoming requests return cached data or an immediate computing status rather than blocking HTTP sockets.

## Key Results

| Metric | Before ([Baseline](loadtest/baseline.md)) | After ([Phase 4](loadtest/after.md) / [Phase 6](loadtest/after.md)) | Context |
| --- | ---: | ---: | --- |
| `burst10s` `p99` & completed (100 req/s, 10s, `STALE`) | 16.95s (597 / 404 dropped) | 302.82ms (1,000 / 0 dropped) | Serving stale rows while refreshing in the background eliminates VU timeouts and dropped requests ([after.md](loadtest/after.md)). |
| `STALE` `p99` (1,000 simultaneous VUs) | 12.19s | 1.77s | Requests return existing cached data immediately instead of waiting on recalculation ([after.md](loadtest/after.md)). |
| `COLD` time-to-first-response (`p50` accepted, 1,000 VUs) | 13.77s (`200`) | 983.06ms (`202 computing`) | Initial cold misses trigger a background refresh and immediately return `202` for 3-second polling ([after.md](loadtest/after.md)). |
| Full calculations per burst (`COLD` / `STALE`) | 1 | 1 | Same single-flight calculation without holding HTTP connections open ([after.md](loadtest/after.md)). |
| `WARM` throughput (same-session median, 200 VUs, 30s) | — | 285.21/s -> 333.39/s (+16.9%) | In-memory final-contest cache skips repeating the `contests` query once a contest is final ([after.md](loadtest/after.md)). |

## Architecture

### System Components

```mermaid
flowchart LR
    EXT["Chrome Extension (MV3)"] -->|"HTTPS POST /contest"| CADDY["Caddy (HTTPS, Port 80/443)"]
    CADDY -->|"Reverse proxy + X-Forwarded-For"| API["Express API (backend/master.js)"]
    API -->|"Lock SET NX PX / DEL"| REDIS[("Redis 7 (Distributed Lock)")]
    API -->|"PK & handle queries / batch upsert"| MYSQL[("MySQL 8 (contests, contest_results, ratingtable, rating_import)")]
    API -->|"Unawaited background refresh"| CF["Codeforces API (standings, ratingChanges, ratedList)"]
    CRON["Daily cron (backend/db/ru.js)"] -->|"Upserts rated users + rating_import"| MYSQL
    CRON -->|"Fetches user.ratedList"| CF
```

### Request Decision Logic (`POST /contest`)

```mermaid
flowchart TD
    REQ["POST /contest (validated contestId, userList)"] --> SETCHECK{"contestId in finalContests Set?"}
    SETCHECK -->|"Yes"| QUERYRES["SELECT * FROM contest_results WHERE contest_id & handle IN (...)"]
    SETCHECK -->|"No"| CONLOOKUP["SELECT row FROM contests WHERE contest_id = ?"]
    CONLOOKUP -->|"MySQL connection error"| FALLBACK["Single-flight Map (inflightWithoutDb) -> Codeforces calc -> 200 array"]
    CONLOOKUP -->|"is_final = 1 and refreshed_at != null"| ADDSET["Add to finalContests Set"] --> QUERYRES
    CONLOOKUP -->|"Missing row / expired (over 300s) / not in backoff"| TRYLCK{"Redis lock acquired or Redis down & not refreshing?"}
    CONLOOKUP -->|"status = failed (under 60s)"| HASD2{"hasData?"}
    CONLOOKUP -->|"hasData and age at most 300s"| QUERYRES
    TRYLCK -->|"Yes"| BGR["Start unawaited pushContestData + release lock/Set in finally"] --> HASD1{"hasData?"}
    TRYLCK -->|"No (busy)"| HASD1
    HASD1 -->|"No"| RET202["Return 202 computing"]
    HASD1 -->|"Yes"| RETSTALE["Query contest_results -> Return 200 data + stale: true"]
    HASD2 -->|"No"| RET503["Return 503 failed + retryAfterSeconds"]
    HASD2 -->|"Yes"| RETSTALE
    QUERYRES -->|"Fresh"| RET200["Return 200 array"]
```

### Stale Request Sequence

```mermaid
sequenceDiagram
    participant Ext as Chrome Extension
    participant Api as Express API
    participant Db as MySQL
    participant Red as Redis
    participant Cf as Codeforces API

    Ext->>Api: POST /contest (contestId, userList)
    Api->>Db: SELECT contests WHERE contest_id = ?
    Db-->>Api: refreshed_at over 300s (stale), is_final = 0
    Api->>Red: SET lock:contest:{id} {uuid} NX PX 300000
    Red-->>Api: OK (lock acquired)
    par Background Refresh
        Api->>Db: Upsert contests status = 'computing', last_attempt_at = NOW()
        Api->>Cf: Fetch standings + ratings / run FFT calculation
        Api->>Db: Batch upsert contest_results (1,000 rows/batch, 100ms pause)
        Api->>Db: Update contests is_final, refreshed_at, status = 'idle'
        Api->>Red: Lua DEL if owner == {uuid}
    and Immediate HTTP Response
        Api->>Db: SELECT * FROM contest_results WHERE contest_id = ? AND handle IN (...)
        Db-->>Api: Cached rows
        Api-->>Ext: 200 OK { data: [...], stale: true }
    end
```

## How It Works

### Rating Calculation

Rating deltas and performance ratings are calculated server-side in [backend/cal.js](backend/cal.js) using Cooley-Tukey Fast Fourier Transform convolution ([backend/conv.js](backend/conv.js)) and integer binary search ([backend/binsearch.js](backend/binsearch.js)). For finished contests (`phase === "FINISHED"`), `cal.js` fetches `contest.ratingChanges` to read authoritative pre-contest ratings and include rated participants; for active rounds without `ratingChanges`, it filters to `participantType === "CONTESTANT"` and loads prior ratings via `loadRatings()`. Missing handles default to `1400`. Across 3 runs in [loadtest/bench_calc.js](loadtest/bench_calc.js), calculating `17,530` participants for contest `2000` averaged `97.21 ms` ([loadtest/baseline.md](loadtest/baseline.md)).

### Freshness Rules and the `contests` Table

Rather than scanning `contest_results`, [backend/db/db.js](backend/db/db.js) stores one metadata row per contest in `contests` (`phase`, `is_final`, `refreshed_at`, `last_attempt_at`, `status`):

- If `is_final = 1` and `refreshed_at` is present, cached results never expire.
- If `is_final = 0` and `refreshed_at` is within `5 * 60` seconds (`300s`), cached results are treated as fresh.
- If `refreshed_at` is older than `300s` or absent, `needsRefresh` is `true`.

### Non-Blocking Refresh with Stale Reads

Requests never await `pushContestData` in the HTTP request path:

- **Fresh (`needsRefresh = false`, `hasData = true`):** Returns `200` with a JSON array of rows.
- **Stale (`hasData = true` and expired or in backoff):** Triggers at most one background refresh (unless in failure backoff) and immediately returns `200` with `{ data: rows, stale: true }`.
- **Cold (`hasData = false`):** Triggers a background refresh and returns `202 { status: "computing" }`. On the standings page, [frontend/scripts/content.js](frontend/scripts/content.js) shows a `"calculating..."` banner and retries every `3,000 ms` up to `10` times (`30s` total retry span), then displays `"still calculating, refresh the page in a minute"` if all `10` retries still receive `202`.

### Redis Lock and In-Process Fallback

Background refreshes coordinate via a Redis key `lock:contest:<contestId>` (`SET ... NX PX 300000`) owned by a `randomUUID()` token and released with a Lua compare-and-delete script inside `finally`. If Redis is unavailable (`!isRedisAvailable()` or Redis error), `queryContestResults` checks an in-process `Set` (`refreshingContests`) so the single API process still runs at most one background refresh per contest instead of spawning one per request.

### Failure Backoff

`pushContestData` records `status = 'computing', last_attempt_at = NOW()` when starting and marks `status = 'idle'` and `refreshed_at = NOW()` on completion. If Codeforces fetching or batch insertion throws, `pushContestData` sets `status = 'failed'` without erasing any prior `refreshed_at`. When `status === 'failed'` and `last_attempt_at` is under `60` seconds old, incoming requests skip triggering another background refresh: if `hasData` is true, stale cached rows are returned (`200 { data, stale: true }`); if no prior rows exist, the API returns `503 { status: "failed", retryAfterSeconds }` and the extension renders `"temporarily unavailable"`.

### Final-Contest Cache

Because a finalized Codeforces contest (`is_final = 1` with `refreshed_at != null`) never becomes non-final, `contestNeedsRefresh` adds `String(contestId)` to an in-process `finalContests` `Set` and never removes entries. Subsequent requests for that contest skip querying `contests` altogether and go straight to `SELECT * FROM contest_results`.

### Rating Import Health Check

When [backend/db/ru.js](backend/db/ru.js) runs (in 5,000-row batches), it updates `rating_import` (`id = 1`, `last_success_at = NOW()`, `row_count`) only after every batch succeeds. In [backend/cal.js](backend/cal.js), `isRatingImportHealthy()` caches the `rating_import` age check for `10` minutes: if the row is missing or `last_success_at` is older than `48` hours, `loadRatings()` logs a warning and calls `loadCodeforcesRatings()` (`user.ratedList`) instead of `ratingtable`. On rejection, `loadCodeforcesRatings()` resets `codeforcesRatingsPromise = null` so subsequent calls can retry. Missing handles still default to `1400`.

### Request Protection and MySQL-Unavailable Fallback

- **CORS & payload caps:** [backend/master.js](backend/master.js) restricts CORS to `https://codeforces.com`, enforces `express.json({ limit: "50kb" })`, validates `contestId` as a positive integer, and caps `userList` at `200` handles.
- **Rate limiting:** `express-rate-limit` limits `POST /contest` per IP (`RATE_LIMIT_WINDOW_MS`, default `60000`; `RATE_LIMIT_MAX`, default `60`). `app.set("trust proxy", 1)` trusts Caddy's `X-Forwarded-For` header without accepting arbitrary proxy chains.
- **MySQL outage single-flight:** On transient or connection MySQL errors (`ECONNREFUSED`, `ETIMEDOUT`, `ENOTFOUND`, `EHOSTUNREACH`, `PROTOCOL_CONNECTION_LOST`, `ECONNRESET`, `ER_CON_COUNT_ERROR`, `EPIPE`), `queryContestResults` enters `queryContestResultsWithoutDb`, sharing one in-flight `getDateForContest(contestId)` promise per contest in `inflightWithoutDb` (cleaned up in `finally`) and filtering per caller.

## Design Decisions and Trade-offs

| Decision | Alternatives considered | Why this choice | Trade-off |
| --- | --- | --- | --- |
| Server-side calculation + MySQL cache | Browser-only prediction on each standings view | Amortizes API fetches and ~97 ms FFT computation across all viewers of a round | Requires hosting an API server, database, and HTTPS endpoint |
| Non-blocking stale reads (`200` stale / `202` computing) | Blocking HTTP connections on lock (`waitForContestLock`) | Drops `burst10s` `p99` from `16.95s` (with `404` dropped requests) to `302.82ms` (`0` dropped) ([after.md](loadtest/after.md)) | First cold visitor polls up to 10x at 3s intervals; stale visitors see the previous snapshot until refresh completes |
| Redis lock + unawaited background task | Dedicated job queue library (e.g. BullMQ + worker tier) | Calculation takes ~97 ms for 17,530 users ([baseline.md](loadtest/baseline.md)); avoids extra worker infrastructure and dependencies | Background work is tied to the API container lifecycle and lost if the API restarts mid-refresh |
| In-process `refreshingContests` `Set` when Redis is down | Fail all uncached requests with `503` or calculate on every request | Preserves availability without duplicate background refreshes during single-instance Redis downtime | Only coordinates within one Node process; multiple replicas would each run a refresh while Redis is unreachable |
| `contests` metadata lookup table | `SELECT MAX(updated_at), MIN(is_final)` over all `contest_results` rows | Doubled baseline `WARM` throughput from `4,454` to `9,470` reqs ([phase2.md](loadtest/phase2.md)) via a 1-row PK lookup | Extra `contests` table must stay updated by `pushContestData` |
| Final-contest in-memory `Set` (`finalContests`) | Query `contests` on every request | Removes 1 of 2 sequential DB round-trips once final, lifting median `WARM` throughput from `285.21/s` to `333.39/s` ([after.md](loadtest/after.md)) | Assumes finalized contests never change; entries stay cached per process |
| MySQL + Redis dual store | MySQL `GET_LOCK` or Redis-only storage | Separates durable indexed storage (`17k+` rows/contest, `~1M` rated handles) from ephemeral TTL locks (`SET NX PX`) | Two backing services to run, healthcheck, and monitor |
| Keep `DB_POOL_SIZE` default at `10` | Raise default pool to `20` or `30` | Same-session pool experiment measured `10` fastest (`9,255` reqs / `627.62ms` p50 vs `8,639` at `20` and `7,851` at `30`, [pool.md](loadtest/pool.md)) | Under heavy concurrent DB saturation, queue wait dominates request latency on higher-latency links unless tuned via `DB_POOL_SIZE` |

## Design Evolution

1. **Baseline ([baseline.md](loadtest/baseline.md)):** Every `WARM` request scanned `contest_results` (`MAX(updated_at), MIN(is_final)` across `17,530` rows), limiting `WARM` to `4,454` reqs (`1.34s` p50), while `COLD`/`STALE` requests blocked in `waitForContestLock` (`13.77s`/`11.68s` p50, `~55%` same-instant connection refusals).
2. **`contests` metadata table ([phase2.md](loadtest/phase2.md)):** Moving freshness flags to a PK-indexed `contests` table more than doubled `WARM` throughput to `9,470` reqs (`617.55ms` p50).
3. **Non-blocking refresh & backoff ([after.md](loadtest/after.md)):** Removing `waitForContestLock` cut `STALE` `p99` from `12.19s` -> `1.77s`, `COLD` accepted `p50` to `983.06ms` (`202`), and turned paced `burst10s` from `597` completed (`404` dropped, `12.28s` p50) into `1,000` completed (`0` dropped, `16.87ms` p50).
4. **Failure backoff, MySQL fallback single-flight, and `WARM` investigation ([after.md](loadtest/after.md)):** Added `inflightWithoutDb` deduplication on MySQL outages and `still calculating` extension messaging. Before assuming Phase 3/4 code regressed `WARM` (`5,778` initial -> `5,264` 3-run median), profiling + re-running `589f43d` (`6,162` reqs, `p50 = 958.63ms`) showed `94.35%` (`859.46ms` of `910.91ms`) of latency was `mysql2` 10-connection pool queueing across two sequential queries per request under local Docker/host contention, with `0` stale responses and `0` calculations.
5. **Final-contest cache ([after.md](loadtest/after.md)):** Caching finalized `contestId`s in `finalContests` removed the `contests` query once a round is final, improving same-session interleaved `WARM` median throughput from `8,719` (`285.21/s`, `686.19ms` p50) to `10,137` (`333.39/s`, `575.06ms` p50).

## Performance

### Methodology

Load tests ran with `k6.exe v2.4.0` against `contestId = 2000` (*Codeforces Round 966 (Div. 3)*, `17,530` participants, `100` random handles per `POST /contest` request) on a single Windows host running k6, Node.js `v20.11.1`, Docker `mysql:8.0`, and Docker `redis:7-alpine`, with `DB_POOL_SIZE = 10` and `RATE_LIMIT_MAX = 1000000` (so load tests measure throughput rather than IP throttling):

- `cold`: `1,000` VUs × `1` iteration starting simultaneously with `contests` and `contest_results` cleared for contest `2000`.
- `stale`: `1,000` VUs × `1` iteration starting simultaneously with cached rows marked non-final and expired (`10` minutes old).
- `warm`: `200` constant VUs for `30s` with finalized cached data (`is_final = 1`).
- `burst10s`: `100` iterations/s paced over `10s` (`1,000` total requests) on a stale contest.

Because background CPU load on a shared single laptop shifts absolute throughput across separate test sessions (e.g. `589f43d` measured `9,255` reqs in [pool.md](loadtest/pool.md) vs `6,162` and `9,398` in later sessions in [after.md](loadtest/after.md)), version comparisons (`A, B, C`) were verified via same-session interleaved runs (`A, B, C, A, B, C, A, B, C`).

### Measured Results (`contestId = 2000`, `DB_POOL_SIZE = 10`)

| Scenario | Metric | Baseline ([baseline.md](loadtest/baseline.md)) | Phase 2 ([phase2.md](loadtest/phase2.md)) | Phase 4/5 ([after.md](loadtest/after.md)) | Phase 6 Same-Session Interleaved Median ([after.md](loadtest/after.md)) |
| --- | --- | ---: | ---: | ---: | ---: |
| `WARM` (200 VUs, 30s) | Requests (RPS) | 4,454 (143.90/s) | 9,470 (310.74/s) | 5,264 (168.82/s) | **10,137 (333.39/s)** vs 8,719 (A) / 9,398 (C) |
| `WARM` (200 VUs, 30s) | `p50` / `p95` / `p99` | 1.34s / 1.62s / 1.72s | 617.55ms / 820.24ms / 983.42ms | 1.07s / 1.77s / 1.99s | **575.06ms** / 770.85ms / 934.76ms |
| `COLD` (1,000 VUs, 1 iter) | `200` / `202` / `503` / Conn Err | 459 / 0 / 0 / 541 | 442 / 0 / 0 / 558 | 0 / 449 / 0 / 551 | — |
| `COLD` (1,000 VUs, 1 iter) | `p50` / `p99` (accepted) | 13.77s / 14.16s | 10.35s / 10.77s | 983.06ms / 1.17s | — |
| `STALE` (1,000 VUs, 1 iter) | `200` / Conn Err | 447 / 553 | 391 / 609 | 378 / 622 | — |
| `STALE` (1,000 VUs, 1 iter) | `p50` / `p99` (ok) | 11.68s / 12.19s | 9.09s / 9.98s | 1.37s / 1.77s | — |
| `burst10s` (100 req/s, 10s, `STALE`) | Completed / Dropped | 597 / 404 | — | **1,000 / 0** | — |
| `burst10s` (100 req/s, 10s, `STALE`) | `p50` / `p95` / `p99` | 12.28s / 16.87s / 16.95s | — | **16.87ms** / 192.37ms / 302.82ms | — |

**Measurement notes:**
- Launching `1,000` simultaneous connections on one Windows machine overflows Node's default TCP accept backlog (`511`), causing `54–62%` `connectex` connection refusals in `cold` and `stale` both before and after non-blocking changes; `burst10s` tests a paced `100 req/s` arrival pattern (`0` errors, `0` dropped iterations).
- Standalone FFT calculation speed (`predict` equivalent, excluding HTTP/DB): `97.21 ms` average (`104.51`, `85.65`, `101.48 ms`) for `17,530` participants in [loadtest/baseline.md](loadtest/baseline.md).

## Known Limitations

- **Single API instance:** Deploying one `api` container in `docker-compose.prod.yml` means container restarts or crashes briefly interrupt API availability (mitigated by `restart: unless-stopped`).
- **Per-process rate-limit store:** `express-rate-limit` uses its default in-memory store, so scaling horizontally across multiple API instances without a shared store splits rate limits per replica.
- **Per-process in-memory caches:** `finalContests`, `refreshingContests`, `inflightWithoutDb`, `ratingImportHealthCache`, and `codeforcesRatingsPromise` live inside one Node process.
- **No automated CI test suite:** `package.json` `test` script is a placeholder (`exit 1`); verification relies on local scripts and `k6` scenarios rather than an automated test runner in CI.
- **Codeforces API dependency:** Uncached contests and stale `ratingtable` refreshes depend on Codeforces HTTP endpoints (`contest.standings`, `contest.ratingChanges`, `user.ratedList`); API downtime triggers `60s` failure backoff and `503` on cold misses.
- **Standings page coupling:** [frontend/scripts/content.js](frontend/scripts/content.js) parses `.standings` DOM selectors on `https://codeforces.com/contest/*/standings*`, and [frontend/scripts/config.js](frontend/scripts/config.js) requires updating `API_BASE_URL` for your domain before loading the extension.

## Scaling Beyond This Design

- **Multiple API replicas behind a load balancer:** Add when single-process Node CPU saturates during peak standings loads or zero-downtime deploys are required.
- **Shared Redis rate-limit store (e.g. `rate-limit-redis`):** Add as soon as more than one API replica sits behind the load balancer so per-IP limits stay global.
- **Dedicated job queue and worker pool (e.g. BullMQ):** Add when multiple API replicas need durable retries, concurrency control, or isolation so large background DB batch writes do not contend with API event loops.
- **Scheduled live-contest poller:** Add if even first-visitor `202` responses or `<=5` minute stale snapshots during active rounds become unacceptable.
- **MySQL read replicas & higher `DB_POOL_SIZE`:** Add if `SELECT * FROM contest_results` read QPS saturates the primary database host.
- **Larger OS `somaxconn` & HTTP `backlog`:** Tune at the Linux kernel (`net.core.somaxconn`) and `server.listen()` layer if extreme instant connection bursts exceed `511` queued SYNs.

## API Reference

### `GET /`

Health endpoint returning:

```json
{
  "status": "ok",
  "message": "Server is working"
}
```

### `POST /contest`

Request body (JSON, `50kb` max payload, `userList` max `200` handles):

```json
{
  "contestId": 2000,
  "userList": ["_beryl_"]
}
```

Responses:

| Status | Meaning | Example Body |
| --- | --- | --- |
| `200` (Fresh) | Cached rows returned as a JSON array | `[{"contest_id":2000,"handle":"_beryl_","performance":960,"delta":-105,"rating":1458,"is_final":1,"created_at":"...","updated_at":"..."}]` |
| `200` (Stale) | Expired snapshot served immediately while background refresh runs | `{"data":[{"contest_id":2000,"handle":"_beryl_","performance":960,"delta":-105,"rating":1458,"is_final":0,"created_at":"...","updated_at":"..."}],"stale":true}` |
| `202` | Cold miss or uncached row; background refresh triggered | `{"status":"computing"}` |
| `503` | Previous refresh failed within the last `60s` and no cached data exists | `{"status":"failed","retryAfterSeconds":42}` |
| `400` | Invalid `contestId`, missing `userList`, or `userList.length > 200` | `{"error":"Invalid contestId or userList"}` |
| `429` | Per-IP rate limit exceeded (`express-rate-limit` default message) | `Too many requests, please try again later.` |

## Database Schema

Defined in [backend/RES.txt](backend/RES.txt), [backend/db/migration.sql](backend/db/migration.sql), and [backend/db/init.sql](backend/db/init.sql):

### `contest_results`

| Column | Type | Purpose |
| --- | --- | --- |
| `contest_id`, `handle` | `INT`, `VARCHAR(100)` (`PRIMARY KEY (contest_id, handle)`) | Composite primary key; secondary index `(handle, contest_id)` |
| `performance`, `delta`, `rating` | `INT` | Calculated performance rating, rating change, and contest-time rating |
| `is_final` | `TINYINT(1)` (default `0`) | Marked `1` after all batches insert for a `FINISHED` round |
| `created_at`, `updated_at` | `TIMESTAMP` | Creation and last-update timestamps |

### `contests`

| Column | Type | Purpose |
| --- | --- | --- |
| `contest_id` | `INT PRIMARY KEY` | Contest identifier |
| `phase` | `VARCHAR(20) NULL` | Latest Codeforces phase (e.g. `FINISHED`) |
| `is_final` | `TINYINT(1)` (default `0`) | `1` once finalized |
| `refreshed_at` | `TIMESTAMP NULL` | Timestamp of last completed snapshot write |
| `last_attempt_at` | `TIMESTAMP NULL` | Timestamp when last background refresh attempt began (used for `60s` failure backoff) |
| `status` | `ENUM('idle','computing','failed')` | Current refresh lifecycle state |

### `ratingtable`

| Column | Type | Purpose |
| --- | --- | --- |
| `handle` | `VARCHAR(100) PRIMARY KEY` | Codeforces handle |
| `rating` | `INT` | Latest imported user rating |

### `rating_import`

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | `INT PRIMARY KEY` | Single status row (`id = 1`) |
| `last_success_at` | `TIMESTAMP` | Updated only after all batches of `ru.js` succeed (`48h` staleness threshold) |
| `row_count` | `INT` | Total handles imported on the last successful run |

## Local Setup

### Prerequisites

- Node.js `v20+`
- Docker (for MySQL `8.0` and Redis `7`), or local MySQL 8 and Redis instances
- Google Chrome (for loading the unpacked Manifest V3 extension)

### Steps

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start MySQL and Redis locally with Docker (initializing the schema from [backend/db/init.sql](backend/db/init.sql)):
   ```bash
   docker network create carrot-net || true
   docker run -d --name carrot-mysql -p 127.0.0.1:3307:3306 \
     -e MYSQL_ROOT_PASSWORD=carrotpass -e MYSQL_DATABASE=carrot \
     -v "$(pwd)/backend/db/init.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro" \
     mysql:8.0
   docker run -d --name carrot-redis -p 127.0.0.1:6380:6379 redis:7-alpine
   ```
   *(If upgrading an existing MySQL schema, apply `backend/db/migration.sql`.)*
3. Create `.env` in the repository root matching `.env.production.example` (for the local Docker commands above: `DB_HOST=127.0.0.1`, `DB_PORT=3307`, `DB_USER=root`, `DB_PASSWORD=carrotpass`, `DB_NAME=carrot`, `REDIS_HOST=127.0.0.1`, `REDIS_PORT=6380`, `PORT=3000`; omit `REDIS_USERNAME` and `REDIS_PASSWORD` if `redis:7-alpine` was started without `--requirepass`).
4. Populate `ratingtable` and `rating_import`:
   ```bash
   node backend/db/ru.js
   ```
5. Start the API server:
   ```bash
   npm start
   ```
6. Load the Chrome extension: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `frontend/` folder. `frontend/scripts/config.js` points to the hosted API (`https://carrot-on-cloud.duckdns.org`). To use a local server, change `API_BASE_URL` to `http://127.0.0.1:3000`.

## Deployment

For server deployment with Docker Compose (`caddy` automatic HTTPS, `api`, `mysql`, `redis` internal-only, healthchecks, non-root Node container, swap setup, DuckDNS/custom DNS, AWS budget alert, and daily `ru.js` cron), follow [DEPLOY.md](DEPLOY.md).

## Load Testing

Requires [k6](https://k6.io/) (`RATE_LIMIT_MAX=1000000` recommended on the backend during load tests so IP throttling does not mask server throughput):

```bash
# Standalone FFT calculation microbenchmark (saves contest_2000_data.json on first run)
node loadtest/bench_calc.js

# Run individual k6 scenarios
k6 run -e SCENARIO=warm loadtest/contest.js
k6 run -e SCENARIO=burst10s loadtest/contest.js
k6 run -e SCENARIO=cold loadtest/contest.js
k6 run -e SCENARIO=stale loadtest/contest.js
```

Detailed test reports and raw command outputs live in [loadtest/baseline.md](loadtest/baseline.md), [loadtest/phase2.md](loadtest/phase2.md), [loadtest/pool.md](loadtest/pool.md), and [loadtest/after.md](loadtest/after.md).

## Project Structure

```text
Carrot-on-Cloud/
├── .dockerignore              # Excludes local env, docs, loadtest, and frontend files from Docker build context
├── .env.production.example    # Documented production environment variable template
├── Caddyfile                  # Reverse proxy configuration forwarding {$DOMAIN} to api:3000 with HTTPS
├── DEPLOY.md                  # Step-by-step EC2 deployment and verification guide
├── Dockerfile                 # Multi-layer node:20-alpine image running backend/master.js as non-root user
├── docker-compose.prod.yml    # Production stack (caddy, api, mysql 8.0, redis 7) with healthchecks and volumes
├── ru.cron.example            # Daily crontab example invoking ru.js inside the api container
├── package.json               # Node package manifest and dependencies
├── backend/
│   ├── binsearch.js           # Integer binary search helper for performance rating lookup
│   ├── cal.js                 # Standings fetch, FFT rating prediction, and rating_import health fallback
│   ├── conv.js                # Cooley-Tukey FFT real-sequence convolution engine
│   ├── master.js              # Express API server, CORS, payload validation, proxy trust, and rate limiting
│   ├── RES.txt                # Reference SQL schema definitions
│   └── db/
│       ├── db.js              # Caching rules, Redis lock, in-memory fallbacks, and batch persistence
│       ├── init.sql           # Fresh-container MySQL initialization schema
│       ├── migration.sql      # Idempotent schema upgrade script for existing databases
│       ├── mysql.js           # mysql2 promise connection pool (configurable DB_POOL_SIZE)
│       ├── redis.js           # redis v5 client with availability state tracking
│       ├── ru.js              # Batched Codeforces user.ratedList importer updating ratingtable & rating_import
│       ├── ruRunner.sh        # Legacy host shell wrapper for running ru.js via cron
│       └── ratingUpdate.js    # Legacy unbatched user.ratedList importer
├── frontend/
│   ├── manifest.json          # Chrome Manifest V3 extension definition
│   ├── icon.png               # Extension icon
│   ├── popup/                 # Extension popup HTML and script
│   └── scripts/
│       ├── config.js          # Configurable backend API_BASE_URL
│       ├── content.css        # Rating tier colors and standings table cell styling
│       └── content.js         # Standings DOM scraper, retry polling, status banner, and column injector
└── loadtest/
    ├── after.md               # Phase 4/5/6 benchmarks, WARM investigation, and interleaved A/B results
    ├── baseline.md            # Phase 0 baseline k6 results and standalone calculation timings
    ├── bench_calc.js          # Standalone RatingCalculator microbenchmark
    ├── contest.js             # k6 load-test script (cold, stale, warm, burst10s)
    ├── handles_2000.json      # Participant handle pool for contest 2000 k6 requests
    ├── phase2.md              # Phase 2 contests metadata table benchmark results
    ├── pool.md                # Phase 2.5 DB_POOL_SIZE experiment (10 vs 20 vs 30)
    └── reference_output.json  # Rule 3 parity snapshot for contest 2000
```

## Acknowledgments and License

The rating-calculation algorithm in this repository is adapted directly from existing open-source Codeforces rating-prediction projects, and this project builds the server-side caching, coordination, and deployment system around it.

Credits:
- [Carrot](https://github.com/meooow25/carrot) by **meooow25**
- [TLE](https://github.com/cheran-senthil/TLE) by **cheran-senthil**
- **algmyr** (FFT rating calculation implementation)
- **ffao** (performance rating calculation)
- Codeforces and **Mike Mirzayanov**

MIT License.
