# Supson POS on a fixed workers.dev staging URL

This branch adds a separate Cloudflare Workers entry point. It does not replace the Bun deployment or migrate existing restaurant data. Keep the Cloudflare account on the Workers Free plan. Use a separate PostgreSQL staging project such as Neon Free, either directly via TLS or through an optional Hyperdrive binding. Cloudflare D1 is not a replacement for the PostgreSQL transactions and RLS used here.

## Provision and secure the staging host

1. Sign in to the account that will own the Worker. In **Workers & Pages**, check or assign its `workers.dev` subdomain. Deploy this branch using Wrangler, or connect the branch with Cloudflare's Git integration. The Worker name is `supson-pos-staging`; the app path is `/pos/`. The deployment initially denies access until its exact origin, Access application, and other settings are configured. Do not deploy to an existing production Worker.
2. Create a Cloudflare Access application protecting the exact Worker hostname including all paths. Allow explicit test emails only. In this architecture the Access assertion is cryptographically verified by the Worker, including issuer and application audience. A claimed email header is not trusted. Leave other deployment/preview hostnames off. Log in to Access using the email that will also receive the Supson invitation.
3. Create a new PostgreSQL database (suggested name: `supson_staging`) in a dedicated disposable staging project. Migrate it with the migration owner's **direct** connection. Grant runtime privileges to a separate LOGIN role with no superuser, no ownership, no inherited elevated roles and no BYPASSRLS. Set the equivalent table and sequence grants as [the Docker initializer](../docker/postgres/init/001-runtime-role.sh) for the migration owner and the runtime role. Provision those default grants *before* running `bun run db:migrate`. Migrate only this isolated database. For the direct Worker connection use a non-pooled URL with a certificate matching its hostname. If using Hyperdrive, attach the staging runtime account, not the migration owner.
4. In **Worker → Settings → Variables and Secrets**, set:

| Name | Kind | Meaning |
| --- | --- | --- |
| `APP_ORIGIN` | variable | Exact HTTPS origin printed by Deploy, e.g. `https://supson-pos-staging.ACCOUNT.workers.dev` (no trailing slash / path). |
| `PLATFORM_ADMIN_EMAIL` | variable | An email allowed by this exact Cloudflare Access application. |
| `ACCESS_TEAM_DOMAIN` | variable | Cloudflare Access team origin such as `https://TEAM.cloudflareaccess.com`. |
| `ACCESS_AUD` | variable | The Access application's 64-hex audience, not an API token. |
| `PLATFORM_BOOTSTRAP_TOKEN` | secret | Random value at least 32 characters, e.g. produced securely by `openssl rand -hex 32`. Keep it out of chat and Git. |
| `DATABASE_URL` | secret | TLS PostgreSQL URL for the runtime user only. Omit if the `HYPERDRIVE` binding is attached. |

5. Visit the URL on Safari. After Access signs in the designated admin, use **ຕັ້ງຮ້ານທົດລອງ** to initialize an empty staging database with a dummy restaurant. Use the secure app form, not chat, for the bootstrap value. Staff have both Access allowlisting and their separate Supson role. Cloudflare Access login is required for every Worker request, and an existing Supson session must belong to the same verified email. Bun/password deployments remain unchanged.
6. From an authenticated browser, check `/api/v1/ready`, an Owner invitation and a second employee, two-device KDS, synthetic payments, no duplicate receipt, and mobile Safari installation. Check uninvited access fails. Check Workers metrics for failed invocations and Free-plan CPU limits. Keep the staging badge present and no real menu, payment, or customer information until the live decision.

## Git-connected builds

On the separate Worker, use `work/supson-workers-staging` as the Git production branch (this controls only the staging Worker), disable preview builds, and set build-only variables `BUN_VERSION=1.4.5` and `NODE_VERSION=22`. Leave the optional build command blank. Set the deploy command to `bunx wrangler@4.129.0 deploy --keep-vars` so that the four plain runtime values configured in the dashboard are retained. The regular `bun run build` command builds the separate Bun server, not the Worker. Keep all traffic behind Access while wiring up a disposable database.

## Reproduce locally

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bash scripts/pilot-v2-acceptance.sh worker
bunx wrangler@4.129.0 deploy --dry-run
```

The integration runner uses disposable PostgreSQL and synthetic signed test assertions. An authenticated live deployment still requires the Cloudflare account, Access configuration and separately provisioned staging database. A fixed workers.dev URL is not a purchased domain and is not a production SLA. Live VAT and the M804 physical printing test remain independent.
