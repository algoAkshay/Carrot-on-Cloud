<div align="center">

# 🥕 Carrot on Cloud

Codeforces rating predictions, computed once and shared with everyone.

<a href="https://chromewebstore.google.com/detail/carrot-on-cloud/glkembmpddpfbaologfmlbkebjcnakmf"><img src="https://img.shields.io/badge/Chrome_Web_Store-Install_Extension-0969DA?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Install from Chrome Web Store" /></a> <a href="https://carrot.algoakshay.com/"><img src="https://img.shields.io/badge/Website-carrot.algoakshay.com-1F2937?style=for-the-badge" alt="Website" /></a>

![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white) ![Node.js](https://img.shields.io/badge/Backend-Node.js-339933?logo=nodedotjs&logoColor=white) ![MySQL](https://img.shields.io/badge/Database-MySQL-4479A1?logo=mysql&logoColor=white) ![Redis](https://img.shields.io/badge/Lock-Redis-DC382D?logo=redis&logoColor=white) ![MIT License](https://img.shields.io/badge/License-MIT-green)

</div>

<p align="center">
  <a href="https://carrot-on-cloud.algoakshay.workers.dev/"><img src="https://carrot-on-cloud.algoakshay.workers.dev/assets/standings.png" alt="Carrot on Cloud on Codeforces Round 1081 (Div. 2) standings" width="800" /></a><br />
  <sub>Codeforces Round 1081 (Div. 2) final standings with predicted Performance and Delta columns.</sub>
</p>

## What you get

- 📊 **Performance, Delta, Percentile, and Next Title columns** right on Codeforces standings pages
- ⚡ **Fast cached results** computed once per contest and shared with everyone
- 🧠 **No heavy math in your browser** — standings downloads and FFT calculations stay on the server
- 🔄 **Immediate stale reads** that keep showing the last cached results while a refresh runs

## Chrome extension

Install from the **[Chrome Web Store](https://chromewebstore.google.com/detail/carrot-on-cloud/glkembmpddpfbaologfmlbkebjcnakmf)**. Version **1.2.2** connects to the API at `https://carrot-api.algoakshay.com`. For live contests, predictions become eligible for background recalculation when older than five minutes and a request arrives; an open page does not refresh itself, so reload the standings page to see updates.

## How it works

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

<details>
<summary>Request flow</summary>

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

</details>

## Built to handle contest spikes

Measured in a local load test of 100 requests/second for 10 seconds on stale data ([loadtest/after.md](loadtest/after.md)):

| Metric | Before | After |
| --- | ---: | ---: |
| p99 latency | 16.95s | 302.82ms |
| Completed requests | 597 | 1,000 |

## Run it yourself

<details>
<summary>Local setup</summary>

```bash
git clone https://github.com/algoAkshay/carrot-on-cloud.git && cd carrot-on-cloud && npm install
docker run -d --name carrot-mysql -p 127.0.0.1:3307:3306 -e MYSQL_ROOT_PASSWORD=carrotpass -e MYSQL_DATABASE=carrot -v "$(pwd)/backend/db/init.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro" mysql:8.0
docker run -d --name carrot-redis -p 127.0.0.1:6380:6379 redis:7-alpine
```

Create `.env` from `.env.production.example` (`DB_HOST=127.0.0.1`, `DB_PORT=3307`, `REDIS_HOST=127.0.0.1`, `REDIS_PORT=6380`, `PORT=3000`), then run `node backend/db/ru.js` and `npm start`, and load `frontend/` unpacked in `chrome://extensions`.

</details>

To deploy on a server with Docker Compose and Caddy HTTPS, follow [DEPLOY.md](DEPLOY.md).

## Credits and license

Rating predictions build on [Carrot](https://github.com/meooow25/carrot) (**meooow25**), [TLE](https://github.com/cheran-senthil/TLE) (**cheran-senthil**), **algmyr** (FFT calculation), **ffao** (performance calculation), and Codeforces (**Mike Mirzayanov**).

MIT License — [github.com/algoAkshay/carrot-on-cloud](https://github.com/algoAkshay/carrot-on-cloud)
