<div align="center">
 
# 🥕 Carrot on Cloud
 
**Codeforces rating predictions, computed on a server and shared with everyone.**
 
[![Install the Extension](https://img.shields.io/badge/Install_the_Extension-0969DA?style=for-the-badge&logo=googlechrome&logoColor=white)](https://carrot-on-cloud.algoakshay.workers.dev/)
 
![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=nodedotjs&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-4479A1?logo=mysql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-DC382D?logo=redis&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-green)
 
<a href="https://carrot-on-cloud.algoakshay.workers.dev/"><img src="https://carrot-on-cloud.algoakshay.workers.dev/assets/standings.png" alt="Codeforces standings with added Performance and Delta columns" width="800"></a>
 
<sub>Codeforces Round 1081 (Div. 2) standings with predicted Performance and Delta.</sub>
 
</div>
 
---
 
## ✨ What you get
 
- 📊 **Performance and Delta columns** right on Codeforces standings
- ⚡ **Fast cached results**, shared by everyone viewing the contest
- 🪶 **Light on your browser**, since the heavy math runs on the server
- 🔄 **No blank screens**: the last results stay visible while new ones load
 
## ⚙️ How it works
 
```text
  ┌──────────────────┐          ┌─────────────┐          ┌──────────────┐
  │ Chrome Extension │──HTTPS──▶│ Express API │─────────▶│  Codeforces  │
  └──────────────────┘          └──────┬──────┘ refresh  └──────────────┘
                                       │
                          ┌────────────┴────────────┐
                          ▼                         ▼
                   ┌─────────────┐           ┌─────────────┐
                   │ MySQL cache │           │ Redis lock  │
                   └─────────────┘           └─────────────┘
```
 
## 📈 Built for contest spikes
 
| Metric | Before | After |
| --- | ---: | ---: |
| p99 latency | 16.95s | **302.82ms** |
| Completed requests | 597 | **1,000** |
 
<sub>Local load test: 100 requests/second for 10 seconds on stale data. <a href="loadtest/after.md">Details</a></sub>
 
## 🛠️ Run it yourself
 
<details>
<summary><b>Local setup</b> (Node.js 20+ and Docker)</summary>
 
```bash
git clone https://github.com/algoAkshay/carrot-on-cloud.git
cd carrot-on-cloud
npm install
 
docker run -d --name carrot-mysql -p 127.0.0.1:3307:3306 -e MYSQL_ROOT_PASSWORD=carrotpass -e MYSQL_DATABASE=carrot -v "$(pwd)/backend/db/init.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro" mysql:8.0
docker run -d --name carrot-redis -p 127.0.0.1:6380:6379 redis:7-alpine
```
 
Create `.env` (local use only):
 
```env
DB_HOST=127.0.0.1
DB_PORT=3307
DB_USER=root
DB_PASSWORD=carrotpass
DB_NAME=carrot
REDIS_HOST=127.0.0.1
REDIS_PORT=6380
PORT=3000
```
 
```bash
node backend/db/ru.js    # import ratings
npm start
```
 
Then load the `frontend/` folder as an unpacked extension at `chrome://extensions`. To use your local server, set `API_BASE_URL` in `frontend/scripts/config.js` to `http://127.0.0.1:3000`.
 
</details>
 
For server deployment, see [DEPLOY.md](DEPLOY.md).
 
## 🙏 Credits
 
Rating predictions build on [Carrot](https://github.com/meooow25/carrot) (**meooow25**) and [TLE](https://github.com/cheran-senthil/TLE) (**cheran-senthil**), with the FFT calculation by **algmyr** and the performance calculation by **ffao**. Thanks to Codeforces and **Mike Mirzayanov**.
 
## 📄 License
 
MIT
 
