# Supson POS: local PostgreSQL pilot test

Requires Bun and project dependencies (`bun install --frozen-lockfile`). Run as your regular non-root development user:

```sh
./scripts/pilot-postgres.sh
```

The runner starts a disposable, loopback-only PostgreSQL cluster on port 55432, creates an isolated database and non-superuser runtime role, runs the actual migrations, then runs the runtime RLS check and the HTTP pilot flow. It stops the cluster and cleans the temporary directory on exit. It ignores application deployment connection variables; never point a pilot test at production or give it restaurant data. Local cluster authentication is trust for the lifetime of this fixture, so don't use the runner on a shared machine with untrusted local users.

If the port is busy, set e.g. `SUPSON_PILOT_PG_PORT=55435`. If PostgreSQL 16 tools are not on PATH, set `SUPSON_PILOT_PG_BIN` to the PostgreSQL binary directory. On x64 Linux the script can fetch its pinned embedded PostgreSQL distribution using npm. If Bun isn't on PATH, use `BUN_BIN=/path/to/bun`.

## What the HTTP pilot covers

- Production-style non-bypass runtime role, tenant database constraints and readiness (separate RLS smoke test).
- Real HTTP sign-in, cookie/organization scoping, staff roles and local Lao menu and catalogue.
- Waiter opens a free-label Lao dine-in ticket, sends two portions, renames the same ticket, sends another round, and retries without duplicate kitchen work.
- Kitchen state progresses one portion separately; the active KDS queue reflects the renamed ticket and excludes finished work.
- Cashier-only billing and cash capture, draft-bill close guard, distinct bill/payment operation scopes even with the same caller key, a stable retry, one audit payment event, and final close.
- Audit includes old/new ticket labels and actor.

Owner and staff accounts are activated using real invitation endpoints and synthetic credentials. Staff are assigned separate roles and use real login. The base pilot does not validate PWA installation, physical devices, Bluetooth pairing or receipt legibility, actual payment-provider integrations, or production deployment.

## Optional browser smoke

With Node, a local installation of Playwright, and its Chromium browser, enable the browser scenario:

```sh
SUPSON_PILOT_BROWSER=1 ./scripts/pilot-postgres.sh
```

For a separately installed Playwright package, set `SUPSON_PLAYWRIGHT_MODULE` to the full path of its `index.mjs`; set `SUPSON_CHROMIUM_BIN` when using a separately installed Chromium binary. The browser drives the actual same-origin `/pos/` routes against the disposable PostgreSQL cluster, not demo mode. It uses a 390 px waiter phone viewport, 1024 px kitchen tablet viewport, and 1440 px cashier desktop viewport, each with a separate login. It orders and routes a manually typed Lao Ticket, moves its item through PREPARING, READY and SERVED, then confirms a synthetic 35,000 LAK cash sale, checks the receipt preview, and closes the Ticket. These headless viewports are not a substitute for iOS Safari/Android hardware testing or a physical Bluetooth print.

## Optional PostgreSQL backup/restore drill

Install the PostgreSQL 16 client tools (pg_dump and pg_restore), then run:

```sh
SUPSON_PILOT_BACKUP_RESTORE=1 ./scripts/pilot-postgres.sh
```

If the matching client binaries aren't on PATH, set `SUPSON_PILOT_PG_CLIENT_BIN` to the directory containing both. The Linux npm fallback for the database server does not provide client tools. The second PostgreSQL cluster listens on loopback port 55433 by default; override using `SUPSON_PILOT_RESTORE_PORT` if needed.

The drill runs migrations and the synthetic workflow on the source, writes a custom PostgreSQL archive and computes its SHA-256, then restores into a **separate fresh cluster** using `pg_restore --exit-on-error --single-transaction`. It recreates the non-bypass runtime role and checks the restored ACL/RLS, compares issued bill and payment rows, Ticket IDs and labels, audit event identities and tender totals, and signs in as the restored cashier through the app API. The default expected reconciliation is one issued bill, ₭105,000 gross and net cash, zero refunds; with the browser scenario enabled, it is two issued bills and ₭140,000 gross and net cash. The output includes a synthetic dump/restore duration, not production RPO/RTO. The temporary archive and both clusters are cleaned up on exit. This feature intentionally refuses deployed hosts and **does not back up your restaurant database**.
