# Deploying Carrot on Cloud to EC2

This guide walks through deploying Carrot on Cloud on a single AWS EC2 Ubuntu server using Docker Compose (`api`, `mysql`, `redis`, and `caddy` for automatic HTTPS).

---

## 1. Launch an EC2 Instance & Configure Security Group

1. Open the AWS EC2 Console and launch a new instance:
   - **OS:** Ubuntu Server 24.04 LTS (64-bit x86).
   - **Instance type:** `t3.micro` (1 vCPU, 1 GB RAM) works with the swap file below, or `t3.small` (2 vCPU, 2 GB RAM) for more headroom.
   - **Storage:** 20 GB `gp3` root volume.
   - **Key pair:** Create or select an `.pem` SSH key pair.
2. In the instance's **Security Group -> Inbound rules**, allow only:
   - **SSH (TCP `22`)** — source: **My IP**
   - **HTTP (TCP `80`)** — source: **Anywhere (`0.0.0.0/0` and `::/0`)** *(required by Let's Encrypt HTTP-01 certificate validation and HTTP->HTTPS redirects)*
   - **HTTPS (TCP `443`)** — source: **Anywhere (`0.0.0.0/0` and `::/0`)**
   - Do **not** expose `3000`, `3306`, or `6379`; only Caddy binds external ports (`80` and `443`).

---

## 2. Connect & Add a 2 GB Swap File

Connect via SSH:

```bash
ssh -i /path/to/your-key.pem ubuntu@YOUR_EC2_PUBLIC_IP
```

Add a 2 GB swap file before building containers. On a 1 GB RAM `t3.micro`, running `npm ci`, MySQL 8.0, Redis, Caddy, and the daily ~1M-row `ru.js` import simultaneously can exhaust physical RAM and trigger the Linux OOM killer; swap prevents crashes during memory spikes:

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h
```

---

## 3. Install Docker and Docker Compose

Install Docker Engine and the Docker Compose plugin on Ubuntu:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker $USER
newgrp docker

docker --version
docker compose version
```

---

## 4. Set Up DNS (Custom Domain or DuckDNS)

Caddy requires a domain name pointing to your EC2 public IP so it can obtain a trusted TLS certificate (the Chrome extension fetches over `https://` from `https://codeforces.com` pages).

- **Option A — Custom domain:** Add an **A** record (e.g. `carrot.yourdomain.com`) pointing to your EC2 public IPv4 address (consider attaching an Elastic IP so restarts do not change the IP). Make sure the API hostname's DNS record is set to **DNS-only** (not proxied) and points to your EC2 Elastic IP.
- **Option B — Free DuckDNS subdomain:** Create a subdomain at [duckdns.org](https://www.duckdns.org) (e.g. `yourname.duckdns.org`) and set its IP to your EC2 public IPv4 address.

Wait until DNS propagates and resolves to your server (`dig +short your-domain` returns your EC2 IP).

---

## 5. Clone, Configure `.env`, Start Stack, & Seed `ratingtable`

Clone the repository into `/opt` (or `$HOME`) and create `.env` from `.env.production.example`:

```bash
sudo mkdir -p /opt/Carrot-on-Cloud
sudo chown $USER:$USER /opt/Carrot-on-Cloud
git clone https://github.com/algoAkshay/Carrot-on-Cloud.git /opt/Carrot-on-Cloud
cd /opt/Carrot-on-Cloud

cp .env.production.example .env
nano .env
```

In `.env`, set at minimum:
- `DOMAIN` to your DNS hostname (no `https://` prefix, e.g. `yourname.duckdns.org`)
- Strong unique values for `DB_PASSWORD`, `MYSQL_ROOT_PASSWORD`, and `REDIS_PASSWORD` (keep `DB_USER` as non-root `carrot` because the `mysql:8.0` Docker image rejects `MYSQL_USER=root`).

Build and start the production stack:

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

Check container status (wait until `mysql` and `redis` show `(healthy)` and `api` + `caddy` are running):

```bash
docker compose -f docker-compose.prod.yml ps
```

### Schema & Migration Notes
- **Fresh start:** On first startup with an empty `mysql_data` volume, `docker-compose.prod.yml` mounts `backend/db/init.sql` into `/docker-entrypoint-initdb.d/01-schema.sql`, automatically creating `contest_results`, `ratingtable`, `rating_import`, and `contests`.
- **Upgrading an existing MySQL database:** If you imported an older pre-existing dump, apply the migration script once:

```bash
docker compose -f docker-compose.prod.yml exec -T mysql \
  sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' < backend/db/migration.sql
```

### Initial `ratingtable` Seed (`ru.js`)
Populate `ratingtable` and record the initial `rating_import` timestamp inside the `api` container (downloads ~1M rated Codeforces users; typically takes 1–3 minutes):

```bash
docker compose -f docker-compose.prod.yml exec api node backend/db/ru.js
```

---

## 6. Set Up Daily `ru.js` Cron Job

Create the log file and add the daily cron job from [ru.cron.example](ru.cron.example):

```bash
sudo touch /var/log/carrot-ru.log
sudo chown $USER:$USER /var/log/carrot-ru.log
crontab -e
```

Add this line (adjust `/opt/Carrot-on-Cloud` if you cloned elsewhere; `-T` disables TTY allocation so it runs cleanly under cron):

```cron
0 3 * * * cd /opt/Carrot-on-Cloud && docker compose -f docker-compose.prod.yml exec -T api node backend/db/ru.js >> /var/log/carrot-ru.log 2>&1
```

---

## 7. Operations: Logs, Restarting, & Updating

- **View logs:**
  ```bash
  docker compose -f docker-compose.prod.yml logs -f api caddy
  ```
- **Restart all services:**
  ```bash
  docker compose -f docker-compose.prod.yml restart
  ```
- **Update to a new version:**
  ```bash
  cd /opt/Carrot-on-Cloud
  git pull
  docker compose -f docker-compose.prod.yml up -d --build
  ```

---

## 8. Set an AWS Billing Budget Alert

1. Open the **AWS Billing and Cost Management** console (`Billing -> Budgets`).
2. Click **Create budget -> Customize (advanced)** (or **Zero spend budget** template if under Free Tier).
3. Choose **Cost budget**, set a low monthly cap (for example `5 USD`), and configure email notifications at 80% and 100% of budgeted spend.

---

## 9. Point the Chrome Extension at Your HTTPS URL

Update [frontend/scripts/config.js](frontend/scripts/config.js) in your local checkout to point to your Caddy HTTPS endpoint:

```js
globalThis.CARROT_CONFIG = {
    API_BASE_URL: "https://yourname.duckdns.org"
};
```

Reload the unpacked extension at `chrome://extensions` (enable Developer mode -> Load unpacked -> select the `frontend/` folder, or click the reload icon).

---

## 10. Verify It Works Checklist

- [ ] `curl -s https://YOUR_DOMAIN/` returns `{"status":"ok","message":"Server is working"}` with a valid HTTPS certificate.
- [ ] `curl -s -X POST https://YOUR_DOMAIN/contest -H "Content-Type: application/json" -d '{"contestId":2000,"userList":["_beryl_"]}'` returns `202` on first cold hit, then `200` with `performance` and `delta` values after background calculation finishes.
- [ ] All four MySQL tables exist and `rating_import` has `id = 1`:
  ```bash
  docker compose -f docker-compose.prod.yml exec -T mysql \
    sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE" -e "SHOW TABLES; SELECT * FROM rating_import;"'
  ```
- [ ] Only ports `80` and `443` (plus `22` for SSH) are open externally; `docker compose -f docker-compose.prod.yml ps` shows healthy `mysql`, `redis`, `api`, and `caddy`.
- [ ] Opening `https://codeforces.com/contest/2000/standings` in Chrome with the extension enabled renders **Performance** and **Delta** columns cleanly.
