# Deployment on one VPS

One server runs everything through `docker-compose.prod.yml`. Only Caddy is reachable from outside.

**What was tested.** The whole stack, the backup and the restore were tested on a development laptop by `pnpm test:smoke`. **Not tested, because they need a real server:** public DNS and certificates, the firewall rules, copying backups off the host, and the language allowances on server hardware. Steps that belong to these are marked *(not tested)*.

## Before you start

- **A sandbox escape would reach everything on this server.** Host nothing else on it, and keep backups elsewhere (D2).
- The worker controls Docker, which is equivalent to root on the host.
- You need Ubuntu 24.04 on x86-64, cgroup v2, a DNS name and at least 4 CPUs. Each sandbox may use one CPU and up to 832 MiB while compiling. While running it may use the memory limit of the problem, at most 1 GiB, plus an allowance for the language and 64 MiB.

## 1. Prepare the host

*(not tested on a fresh server)*

1. Install Docker Engine from Docker's own repository, and `git`.
2. Install gVisor's `runsc` from its own repository (<https://gvisor.dev/docs/user_guide/install/>). The tests used `release-20261224.0`.
3. Register it in `/etc/docker/daemon.json`, then restart Docker:

   ```json
   {
     "runtimes": {
       "runsc": { "path": "/usr/bin/runsc", "runtimeArgs": ["--in-sandbox-cgroup=v2"] }
     }
   }
   ```

   `--in-sandbox-cgroup=v2` is required: the supervisor measures through it. Adding `--signal-unkillable-policy=linux` is meant to be a second layer of protection for the supervisor. It has not been tested here, so run the security suite after adding it.
4. Allow only SSH and the web:

   ```
   sudo ufw default deny incoming
   sudo ufw allow OpenSSH
   sudo ufw allow 80/tcp
   sudo ufw allow 443
   sudo ufw enable
   ```

   **Docker's published ports bypass `ufw`.** What protects PostgreSQL, Redis and the metrics is that the Compose file does not publish them. Use the provider's firewall as well.
5. Create the job directory. The worker runs as user 1000:

   ```
   sudo install -d -o 1000 -g 1000 -m 700 /var/lib/codearbiter/jobs
   ```

## 2. Configure

```
git clone <repository> codearbiter && cd codearbiter
cp .env.prod.example .env.prod && chmod 600 .env.prod
```

Fill in `.env.prod`. The comments there explain each value.

- **DNS:** point an A record at the server first. Do not add an AAAA record. Docker can hide IPv6 clients behind one address of its own, and they would share one rate limit.
- **CPUs:** `JUDGE_CPUSET` pins the sandboxes and `APP_CPUSET` everything else. Keep them apart, on whole cores if the server shows sibling threads (`lscpu -e`). The Docker daemon itself is not pinned.
- **Workers:** fewer sandboxes than physical cores in `JUDGE_CPUSET`. A full judge measured up to twice the CPU time for the same program (`benchmarks.md`).

These are fixed in the Compose file: `NODE_ENV=production`, `SANDBOX_RUNTIME=runsc`, `COOKIE_SECURE=true` and `TRUSTED_PROXY_HOPS=1`.

## 3. Start

```
scripts/build-images.sh
alias prod='docker compose --env-file .env.prod -f docker-compose.prod.yml -f docker-compose.observability.yml'
prod up -d --wait
```

Leave out the second file to run without Prometheus and Grafana. Migrations run first, on every start. The worker checks a sandbox of each language before it takes work, and exits if one fails: `prod logs judge-worker`.

Create the first admin and the starter problems. The password must have at least 8 characters:

```
read -rs SEED_ADMIN_PASSWORD && export SEED_ADMIN_PASSWORD
prod run --rm -e SEED_ADMIN_USERNAME=admin -e SEED_ADMIN_EMAIL=you@example.com \
  -e SEED_ADMIN_PASSWORD migrate node prisma/seed.ts
```

**Before opening registration**, run the security suite on this server. It needs Node 22 and pnpm:

```
SANDBOX_RUNTIME=runsc JUDGE_CPUSET=2-3 pnpm --filter @codearbiter/runner test:security
```

Then set `REGISTRATION_ENABLED=true` and run `prod up -d`.

## 4. Watch

Prometheus and Grafana listen on the server's loopback address only. Open a tunnel and sign in to <http://localhost:3001> as `admin` with `GRAFANA_ADMIN_PASSWORD`. The dashboard is the home page.

```
ssh -L 3001:127.0.0.1:3001 you@server
```

There are no alerts. Look at the oldest due outbox event, IE verdicts and waiting runs.

## 5. Back up

```
KEEP_DAYS=14 scripts/backup-db.sh /var/backups/codearbiter
```

It writes one file, checks that it can be read to the end, and prints its name. PostgreSQL holds everything worth keeping. Redis is not backed up, because its contents are rebuilt.

A backup on the same server does not survive that server. Copy it away, **encrypted**, because it holds password hashes, users' code and hidden tests. For example, daily from cron with restic *(not tested)*:

```
0 3 * * * cd /opt/codearbiter && KEEP_DAYS=14 scripts/backup-db.sh /var/backups/codearbiter && restic backup /var/backups/codearbiter
```

Keep a copy of `.env.prod` in a password manager.

## 6. Restore

A restore always goes into a new database, so it cannot damage the current one. Practise it.

```
scripts/restore-db.sh /var/backups/codearbiter/codearbiter-20270101T030000Z.dump restored_20270101
```

To go live with it, set `POSTGRES_DB=restored_20270101` in `.env.prod` and run `prod up -d --wait`. Submissions made after the backup are lost. Runs that were unfinished at that time are judged again.

On a new server, do steps 1 to 3 first, without the admin.

## 7. Update

```
git pull
scripts/backup-db.sh /var/backups/codearbiter
scripts/build-images.sh
prod up -d --wait
```

The site is briefly unavailable. Stopping workers get 20 seconds to finish, then give their runs back without using up an attempt.

Always upgrade the web app and the API together: each rejects fields that it does not know.

New starter problems are not added by an update. To add them, run the seed command of [section 3](#3-start) again with the same admin email. It skips every problem whose slug already exists.

Change the number of workers with `JUDGE_WORKERS` in `.env.prod` and `prod up -d`.

## Limitations

- One server: if it is down, the site is down.
- An escape from gVisor reaches the worker's host, and with it the database.
- The Docker daemon and gVisor's helper processes compete with other work for CPUs, so timings vary more under load.
- No email verification, no password reset by users, no alerts.
- Registration has a rate limit but no other protection against automated accounts.
- PostgreSQL major upgrades need a dump and a restore.
