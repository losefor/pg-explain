# Deploying `pg-explain serve`

Self-hosted only: the studio and its SQLite store run on infrastructure you
control, and never leave your network. There is no built-in TLS termination —
put a reverse proxy in front for HTTPS and network exposure control.

## Docker

```
docker build -t pgexplain .
mkdir -p config && cp examples/pgexplain.fleet.json config/pgexplain.json
docker run -d --name pgexplain \
  -p 127.0.0.1:5177:5177 \
  -v pgexplain-data:/data \
  -v "$(pwd)/config:/config:ro" \
  -e PGX_PROD_PASSWORD=... \
  pgexplain
```

Or `docker compose -f examples/docker-compose.yml up`. The container's
entrypoint always binds `0.0.0.0` and passes `--unsafe-host` — this is
required for the container to be reachable at all (a container's own loopback
isn't reachable from outside it). Control actual exposure with the port
mapping (bind to `127.0.0.1:5177:5177` and put a reverse proxy in front, as
above) or Docker network policy, not with pgexplain's own host check.

## Team auth

Two modes, chosen automatically by whether any user account exists:

- **Local mode** (default, zero users): every `/api` request needs the
  ephemeral per-session token printed in the studio URL. Fine for a single
  operator or a container reachable only through your own reverse proxy /
  VPN. This is what the image ships with — `--unsafe-no-auth` in the
  entrypoint is an explicit acknowledgment of exactly this.
- **Team mode** (one or more users): the token stops working; everyone logs
  in with a username/password (session cookie) or an API key
  (`Authorization: Bearer pgx_<lookup>_<secret>`), each with a role —
  `readonly` (GET only) or `admin` (can mutate: connections, alerts, other
  users).

Add the first account (in the container, or directly if you're running the
binary):

```
docker exec pgexplain node dist/cli.js users add alice --role admin
# or, running the CLI yourself against the same PGEXPLAIN_DATA_DIR:
pg-explain users add alice --role admin
```

This prints a generated password once (or pass `--password ...` yourself).
**Team mode only takes effect on the next restart** — the running process
decided its mode at boot. Once restarted, non-loopback binds no longer need
`--unsafe-no-auth` at all (a real account is now the protection), though
leaving it in the container entrypoint is harmless since it only matters
when zero users exist.

Manage accounts and machine credentials:

```
pg-explain users add <username> [--role admin|readonly] [--password ...]
pg-explain users list
pg-explain users passwd <username> [--password ...]   # also ends their sessions
pg-explain users rm <username>

pg-explain apikeys create <name> [--role admin|readonly]   # token shown once
pg-explain apikeys list
pg-explain apikeys rm <id>
```

Config lives at `/config/pgexplain.json` (read-only mount) and uses
`${VAR}` substitution for DSN passwords — see
[examples/pgexplain.fleet.json](../examples/pgexplain.fleet.json). Never bake
a password into the file; pass it as a container env var instead.

Data (the SQLite store) lives at `/data`, controlled by `PGEXPLAIN_DATA_DIR`.
Mount a named volume so it survives container recreation.

## Prometheus / Alertmanager

`GET /api/metrics` exposes OpenMetrics text: `pgx_cache_hit_ratio`,
`pgx_numbackends`, `pgx_agent_last_tick_seconds`, `pgx_top_query_mean_ms`
(top 10 by total time per project) and the counters `pgx_ticks_total`,
`pgx_tick_failures_total`, `pgx_captures_total`. It's mounted under `/api`
so it's protected the same way every other route is — create a readonly API
key for the scraper and point Prometheus at it:

```yaml
scrape_configs:
  - job_name: pgexplain
    metrics_path: /api/metrics
    authorization:
      credentials: pgx_<lookup>_<secret>   # from `pg-explain apikeys create prometheus --role readonly`
    static_configs:
      - targets: ["pgexplain:5177"]
```

An **Alertmanager** channel (`{type: "alertmanager", config: {url: "http://alertmanager:9093"}}`,
or the "Alertmanager" button in the Alerts screen) posts firing/resolved
alerts to `<url>/api/v2/alerts` — the standard v2 alerts API, no extra config
needed on the Alertmanager side.

## Reverse proxy (TLS)

### Caddy

```
monitor.example.com {
  reverse_proxy 127.0.0.1:5177
}
```

Caddy handles the TLS certificate automatically (ACME).

### nginx

```
server {
  listen 443 ssl;
  server_name monitor.example.com;
  ssl_certificate     /etc/letsencrypt/live/monitor.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/monitor.example.com/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:5177;
    proxy_set_header Host $host;
  }
}
```

`pg-explain serve` validates the `Host` header against the bind address (or
`--unsafe-host`'s value) — set `proxy_set_header Host $host;` so the proxied
request keeps the public hostname the browser sent, or the app will reject it.

## systemd (bare-metal / VM, no Docker)

```ini
# /etc/systemd/system/pgexplain.service
[Unit]
Description=pgexplain serve
After=network-online.target

[Service]
Type=simple
User=pgexplain
Environment=PGEXPLAIN_DATA_DIR=/var/lib/pgexplain
EnvironmentFile=/etc/pgexplain/env   # PGX_PROD_PASSWORD=... etc.
ExecStart=/usr/bin/node /opt/pgexplain/dist/cli.js serve --config /etc/pgexplain/pgexplain.json
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

`serve` binds loopback by default, so run the reverse proxy on the same host
(or set `--host` to a private interface + `--unsafe-host` for a private
network, still behind a proxy for TLS).

## Health checks

- `GET /healthz` — bare liveness pulse (process is up, HTTP server responds).
  Unauthenticated, no data. Use for a container/orchestrator liveness probe.
- `GET /readyz` — `200` when the SQLite store is queryable and (if any
  projects are configured) no project's collector has errored or gone stale
  (no heartbeat in the last 3 minutes). `503` otherwise, with
  `{ok, projects, stale: [names], errored: [names]}`. Use for a readiness
  probe / load-balancer health check — a `503` here means "don't route
  traffic here yet / something's collector-side is broken," not "restart me."

Both are mounted before the bearer-token check, so an orchestrator's probe
never needs the session token.

## Backup / restore

The store is a single SQLite file (WAL mode) at
`$PGEXPLAIN_DATA_DIR/studio.db`. Back it up online without stopping the
process:

```
sqlite3 /data/studio.db ".backup /backup/studio-$(date +%F).db"
```

(`VACUUM INTO` works too and additionally compacts: `sqlite3 /data/studio.db
"VACUUM INTO '/backup/studio-$(date +%F).db'"`.)

To restore: stop the container/service, replace `studio.db` (and its
`-wal`/`-shm` siblings, if present — delete them, they'll be recreated) with
the backup file, start it back up.

## Upgrades

Schema changes are additive-only (new tables / `ALTER TABLE ADD COLUMN`,
never a destructive migration) specifically so an old backup always opens
cleanly against a newer binary. Pull the new image / binary and restart;
no migration step is required.

## Least-privilege database role

The monitor only needs read access to statistics views:

```sql
CREATE ROLE pgx_monitor WITH LOGIN PASSWORD '...';
GRANT pg_monitor TO pgx_monitor;
GRANT CONNECT ON DATABASE app TO pgx_monitor;
```

`pg_monitor` (built into Postgres 10+) grants read access to
`pg_stat_statements`, `pg_stat_activity`, and the other stats views across
all users' sessions — without needing superuser. Check the connection with
`pg-explain monitor --check` or `pg-explain serve --check --config ...`
before deploying (see below).

## Preflight

Before pointing a new project at a database, run the onboarding checklist:

```
pg-explain monitor --dsn "$DSN" --project prod --check
pg-explain serve --config pgexplain.json --check   # checks every project
```

It verifies connectivity, PostgreSQL version, that `pg_stat_statements` is
installed and tracking, `track_io_timing`, role visibility (`pg_monitor` or
superuser), and that `EXPLAIN` works — each check reported independently with
a remediation for anything that's off, rather than failing on the first
missing prerequisite.
