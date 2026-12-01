# Docker deployment plan: production and staging on one AWS server

## Context
We're moving the Express + Prisma backend, the Next.js frontend and PostgreSQL off Railway and Neon onto one AWS server the team owns. Everything runs in Docker. We rehearse it first on Docker Desktop, then deploy to the real server over SSH. Phase 1 (Docker Desktop) is done; Phase 2 (AWS) is next.

---

## Configuration

### 1. Three images, three containers per environment

An **image** is a packaged app, like an installer. A **container** is a running copy of an image.

| Image | Where it comes from | Containers made from it |
|---|---|---|
| `backend` | built from `backend/Dockerfile` (already exists) | `prod-api`, `stage-api` |
| `frontend` | built from `frontend/Dockerfile` (new) | `prod-web`, `stage-web` |
| `postgres:17-alpine` | official image, downloaded, not built | `prod-db`, `stage-db` |

That's 3 images and 3 containers per environment, so **6 containers** on the server.

The frontend has to be built **once per environment**. Next.js writes `NEXT_PUBLIC_API_URL` into the JavaScript at build time, so the production build points to the production API and the staging build points to the staging API.

### 2. Two environments on one server: how they stay separate

| What could leak between environments | How we keep it separate |
|---|---|
| **Code version** | Two git checkouts on the server: `/srv/marketing/stage` (follows `deploy/stage`) and `/srv/marketing/prod` (follows `master`). Staging can run new code while production stays on the tested version. To release, merge `deploy/stage` into `master` |
| **Container names** | The Docker Compose *project name* (`-p prod` or `-p stage`) adds a prefix to everything: `prod-api-1`, `stage-api-1` |
| **Database data** | Each environment gets its own Postgres container and its own volume (`prod_db_data`, `stage_db_data`) |
| **Network** | Each project gets a private Docker network. `stage-api` can't reach `prod-db` at all |
| **Secrets and config** | Each checkout has its own `.env` file: different DB password, JWT secrets and API URL. The files exist only on the server, never in git |
| **Ports** | Production uses 3000 (web) and 4000 (api). Staging uses 3001 and 4001. All are bound to `127.0.0.1`, so they can't be reached from the internet |
| **Server resources** | Staging containers get memory limits so a staging bug can't starve production |

Both environments run with `NODE_ENV=production`, because `backend/src/config/env.ts` only allows `development`, `production` or `test`. What makes them different is the `.env` file, not this flag.

### 3. How Nginx fits in

Nginx is **installed directly on the server** (not in Docker). It's the only thing listening on ports 80 and 443. It reads the domain of each request and forwards it to the right container port:

```
Internet ──443──► Nginx (on server, HTTPS via certbot)
                   ├─ app.<domain>        → 127.0.0.1:3000  prod-web
                   ├─ api.<domain>        → 127.0.0.1:4000  prod-api  ──► prod-db   (private network)
                   ├─ stage.<domain>      → 127.0.0.1:3001  stage-web
                   └─ stage-api.<domain>  → 127.0.0.1:4001  stage-api ──► stage-db  (private network)
```

- There's one config file, `/etc/nginx/sites-available/marketing.conf`, with 4 `server { server_name …; proxy_pass http://127.0.0.1:<port>; }` blocks.
- Running `sudo certbot --nginx -d app.<domain> -d api.<domain> …` gets free HTTPS certificates and renews them automatically.
- In the AWS Security Group, open only 22 (SSH, from your IP), 80 and 443. Ports 3000–4001 and 5432 stay closed.

---

## Phase 1: run on Docker Desktop (local rehearsal)

**Goal:** prove the images build and both environments run side by side before touching AWS.

1. Add the files listed under "Files", below.
2. Create `deploy/.env.prod` and `deploy/.env.stage` locally from the examples.
3. Start both environments:
   ```
   docker compose -p prod  --env-file deploy/.env.prod  -f deploy/docker-compose.yml up -d --build
   docker compose -p stage --env-file deploy/.env.stage -f deploy/docker-compose.yml up -d --build
   ```
4. Check them:
   - Docker Desktop shows 6 running containers in 2 groups (`prod`, `stage`).
   - `curl localhost:4000/health` and `curl localhost:4001/health` both answer.
   - `localhost:3000` (prod web) and `localhost:3001` (stage web) open, and each logs in against its own API.
   - Create data in staging and confirm it does **not** show up in production.
   - Run `docker compose -p stage down` and `up` again, and confirm the data is still there (the volume works).
5. Locally there's no Nginx: you open the ports directly. Nginx is only needed on the real server, for domains and HTTPS.

**Status: done (2026-11-30).** All the checks above passed. Also confirmed: staging's API can't reach production's database on the network, and CORS only allows each environment's own frontend.

### Command cheat sheet

Every command has the same three parts, which pick the environment:

```
docker compose  -p stage                     --env-file deploy/.env.stage      -f deploy/docker-compose.yml   <action>
                └ project name: prefixes     └ settings for this environment   └ the recipe (same for both)
                  containers, network, volume
```

Swap `-p stage` + `.env.stage` for `-p prod` + `.env.prod` to target production. Run them from the repo root.

**Start / update**

| Command (after the three parts above) | What it does |
|---|---|
| `up -d --build` | Builds images from current code, then starts or replaces the containers. `-d` runs them in the background. Use after every code change |
| `up -d` | Starts the containers without rebuilding. Use after changing only the `.env` file (containers get recreated with the new values) |
| `build --no-cache web` | Rebuilds one image from scratch, when you suspect a stale build |

**Look around**

| Command | What it does |
|---|---|
| `ps` | Lists this environment's containers, their status (`healthy`?) and ports |
| `logs -f api` | Follows the API's output live (Ctrl+C to stop). Migration errors and crashes show up here |
| `logs --tail 50 db` | Last 50 lines from the database |
| `docker ps` | (without the three parts) Every running container on the machine, both environments |
| `docker volume ls` | All volumes. You should see `prod_db_data` and `stage_db_data` |

**Run something inside a container**

| Command | What it does |
|---|---|
| `exec api node_modules/.bin/tsx prisma/seed.ts` | Seeds the database: admin account, permissions, tiers, LOS client. Safe to run again (skips what exists). `prisma db seed` does **not** work in the container, because it can't find `tsx` |
| `exec api node_modules/.bin/prisma migrate status` | Shows which migrations have been applied |
| `exec db psql -U marketing -d marketing_stage` | Opens a SQL prompt in the staging database (`\dt` lists tables, `\q` quits). Use `marketing_prod` for production |
| `exec api sh` | Opens a shell inside the API container to look around (`exit` to leave) |

**Stop**

| Command | What it does |
|---|---|
| `restart api` | Restarts one container |
| `down` | Stops and removes the containers and network. **Data is kept** in the volume |
| `down -v` | Same, but **also deletes the database volume**. All data in that environment is gone. Never run this on the server for prod |

**Quick checks**

```bash
curl localhost:4001/health                 # API alive? → {"status":"ok"}
curl -X POST localhost:4001/api/v1/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"adminmkt@dlt.com","password":"Admin1234!"}'
```

### Things to remember

- **Image vs container:** `up --build` makes a new image. The old container is replaced and the volume is reattached, so data stays.
- **Migrations are automatic:** the API runs `prisma migrate deploy` every time it starts (see `backend/Dockerfile`). A failed migration means the API keeps restarting, so check `logs api`.
- **Frontend URL is baked in:** changing `API_PUBLIC_URL` needs `up -d --build`, not just `up -d`, because the frontend must be rebuilt.
- **`NODE_ENV=production` in both environments:** set in the compose file. The `.env` file is what makes staging different.
- **Seeding in production mode needs** `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `LOS_CLIENT_ID` and `LOS_CLIENT_SECRET` set in the env file.
- **Port clash:** local `pnpm dev` (backend on 4000) clashes with prod's port 4000. Stop the prod containers first.

## Phase 2: deploy to the AWS server (SSH)

**Server (checked 2026-12-01):** Ubuntu 26.04.1 LTS (`resolute`), **arm64 (AWS Graviton)**, region `ap-southeast-1` (Singapore), 4 vCPU, 15 GB RAM, 48 GB disk (46 GB free), no swap. **Users:** each person SSHes in with their own personal account and key, then runs `sudo -iu ubuntu`. All deployment work (Docker, `/srv/marketing`) is done as the shared `ubuntu` user, which is in the `docker` group. Plenty for 6 containers. Disk is the resource to watch: old images and uploads stored in Postgres grow over time.

1. **Prepare the server (once):** SSH in, install Docker and the Compose plugin, Nginx, Certbot and git. Swap: skipped. 15 GB RAM covers about 7 GB of container limits plus builds; add 2 GB swap if the server is ever downsized. Turn on automatic security updates (`unattended-upgrades`). Set up the Security Group: 22 (from your IP only), 80, 443.
2. **DNS:** point the 4 subdomains (A records) at the server's IP.
3. **Code:** clone the repo twice, into `/srv/marketing/prod` and `/srv/marketing/stage`, with `prod` on `master` and `stage` on `deploy/stage`. Create the real `.env` file in each (by hand or `scp`, then `chmod 600`). Use new secrets, different per environment, and save them in a password manager.
4. **Staging first:** `docker compose -p stage … up -d --build` → seed it (`exec api node_modules/.bin/tsx prisma/seed.ts`) → set up Nginx → certbot → test `https://stage-api.<domain>/health`, the web login, and the Flutter app against staging.
5. **Production data from Neon (order matters):**
   1. Start **only** the database: `docker compose -p prod … up -d db`. If the API starts first, it runs migrations on the empty database and the restore then clashes with those tables.
   2. Stop writes on Railway (maintenance window), then `pg_dump` from Neon. Run `pg_dump` from a `postgres:17` container so its version is at least Neon's.
   3. `pg_restore` into `prod-db`, then start everything: `up -d --build`. The API's `migrate deploy` should report no pending migrations.
   4. **Do not run the seed on production after restoring.** It resets tier `rewardPoints`/`minLoanCount` to the defaults and overwrites the LOS client secret (see `backend/prisma/seed.ts`).
6. **Production:** set up Nginx and certbot for `app.` and `api.`, test, then switch clients over (see "Still to decide": the mobile app and LOS backend must point at the new API URL). Keep Railway running until the new setup is confirmed.
7. **Backups:** a daily cron job runs `pg_dump` for each database, compresses it and uploads it to S3. Uploaded files are stored in Postgres (`STORAGE_DRIVER=db`), so this covers them too. Do a test restore once to prove backups work.
8. **Housekeeping:** limit Docker log size (`logging: max-size`) in the compose file, so logs can't fill the disk. Run `docker image prune` regularly: every `--build` leaves the old image behind.
9. **Updating later:** `cd /srv/marketing/stage && git pull && docker compose -p stage … up -d --build`. Migrations run automatically when the API container starts. Expect a few seconds of downtime while the container is swapped.

### Viewing data with DBeaver (from your Mac)

DBeaver connects through an **SSH tunnel** using your existing SSH key. No database port is opened in the AWS Security Group; only 22 stays open.

```
Mac: DBeaver ══ SSH (port 22, your key) ══► server: 127.0.0.1:<DB_PORT> ──► prod-db / stage-db
```

**On the server:** the database needs a port open only on the server's own `127.0.0.1`. That's the override file `deploy/docker-compose.dbport.yml` (prod `DB_PORT=5432`, stage `DB_PORT=5433`), added with a second `-f`:

```bash
docker compose -p stage --env-file deploy/.env.stage \
  -f deploy/docker-compose.yml -f deploy/docker-compose.dbport.yml up -d
```

**In DBeaver:** New Database Connection → PostgreSQL, one connection per environment.

| Tab | Field | Staging | Production |
|---|---|---|---|
| Main | Host | `127.0.0.1` | `127.0.0.1` |
| Main | Port | `5433` | `5432` |
| Main | Database | `marketing_stage` | `marketing_prod` |
| Main | Username / Password | read-only user (below) | read-only user (below) |
| SSH | Use SSH Tunnel | ✔ | ✔ |
| SSH | Host / Port | server IP / `22` | server IP / `22` |
| SSH | User / Auth | **your personal SSH account** (not `ubuntu`) / Public Key | same |
| SSH | Private key | the key file you `ssh` with | same |

Host is `127.0.0.1` because DBeaver reaches the database *after* arriving on the server through SSH.

**Protecting production (required for the prod connection):**
1. **General → Connection type: Production.** DBeaver colours it red and asks for confirmation before saving data changes.
2. **General → tick "Read-only connection".**
3. **Read-only Postgres user:** connect with a user that can only `SELECT`, not the `marketing` owner. Then even a SQL mistake can't change data. Create it once per database:
   ```sql
   CREATE ROLE viewer LOGIN PASSWORD '<strong password>';
   GRANT CONNECT ON DATABASE marketing_prod TO viewer;
   GRANT USAGE ON SCHEMA public TO viewer;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO viewer;
   ALTER DEFAULT PRIVILEGES FOR ROLE marketing IN SCHEMA public GRANT SELECT ON TABLES TO viewer;  -- tables added by future migrations
   ```

The same setup works on Docker Desktop without the SSH tab: connect straight to `127.0.0.1:<DB_PORT>`.

---

## Files
Done in Phase 1:
- `frontend/Dockerfile`, `frontend/.dockerignore`, and `output: "standalone"` in `frontend/next.config.ts`
- `deploy/docker-compose.yml`: one file used by both environments (db + api + web, ports and URLs read from the env file)
- `deploy/.env.prod.example`, `deploy/.env.stage.example`, plus `deploy/.gitignore` for the real ones
- `backend/src/app.ts` + `backend/src/config/env.ts`: limit CORS to the frontend domains (new `CORS_ORIGINS` variable)

To do in Phase 2:
- `deploy/nginx/marketing.conf`: the Nginx config to copy onto the server
- `deploy/scripts/backup.sh`
- `deploy/docker-compose.dbport.yml` + `DB_PORT` in both env examples: database port on `127.0.0.1` for DBeaver
- SQL for the read-only `viewer` user (DBeaver)
- `logging: max-size` for each service in `deploy/docker-compose.yml`
- Rewrite `infrastructure/deployment/docker.md` (it currently describes Railway) as the step-by-step guide

## Later: switching picture uploads from Postgres to AWS S3

Today `STORAGE_DRIVER=db`: uploaded pictures are stored as bytes in the `StoredFile` table and served at `${APP_URL}/files/<id>`. Fine for now; one `pg_dump` backs up data and pictures together.

**Switch when** pictures grow past a few GB or backups get slow. Check with:
```sql
SELECT count(*), pg_size_pretty(sum(size)::bigint) FROM "StoredFile";
```

**Checklist:**
1. **Fix `backend/src/shared/storage/s3.storage.ts` for AWS** (it was written for Neon Object Storage):
   - Bucket name from a new `S3_BUCKET` env var instead of the hard-coded `'uploads'`. Use one bucket per environment.
   - Pass `credentials` only when `AWS_ACCESS_KEY_ID` is set, so on EC2 the SDK uses the instance's IAM role.
   - Without `AWS_ENDPOINT_URL_S3`, build AWS-style URLs (`https://<bucket>.s3.<region>.amazonaws.com/<key>`) and drop `forcePathStyle`.
2. **AWS:** create the buckets and allow public **read** for pictures (bucket policy, or CloudFront in front). Give the server's IAM role `s3:PutObject` and `s3:DeleteObject` on them.
3. **Keep old pictures working:** in `backend/src/app.ts`, serve `/files/:id` regardless of `STORAGE_DRIVER`. Today it only exists when the driver is `db`, so switching would 404 every old picture.
4. **Optional clean-up:** a one-time script copies `StoredFile` rows to S3, rewrites the saved URLs, and then empties the table.
5. Set `STORAGE_DRIVER=s3` + `S3_BUCKET` + `AWS_REGION` in the env file, then `up -d` (no `--build` needed).

**Migration note (Railway → AWS):** saved picture URLs are absolute (`${APP_URL}/files/<id>`). If the production API domain changes during the move, rewrite those URL prefixes in SQL after restoring. Keeping the same API domain avoids this.

## Still to decide
- The real domain names
- **Who calls the current production API URL, and how they switch:** the Flutter app and the LOS backend. If they use a Railway URL, the mobile app needs a new release (or the old URL must keep working) before Railway is turned off
- Whether the database should later move to AWS RDS (server size is fine for now)
- Where backups go: S3 bucket name, and how the server gets S3 access (an IAM role on the instance, not keys in a file)
- Whether to keep building on the server or move builds to GitHub Actions later
