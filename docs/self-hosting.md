# Self-hosting Unseat

This guide covers running Unseat on your own server with Docker, and on Azure
Container Apps. Every command here is meant to be copied as is. On Vercel, use
the Deploy button in the README instead; this page only matters there for the
[environment variable list](#environment-variables).

You need:

- A server or VM with Docker and Docker Compose (any recent version).
- A domain name you control, if you want email in and out.
- A [Resend](https://resend.com) account for email (free tier is fine to start).
- An OpenAI or Anthropic API key for the AI features (optional; you add it in
  the app, not here).

## Quick start with Docker Compose

1. Get the code:

   ```bash
   git clone https://github.com/w00tw00t111/unseat.git
   cd unseat
   ```

2. Create a file called `.env` next to `docker-compose.yml` with three secrets.
   Generate each one with `openssl rand -hex 32` (any long random string works):

   ```
   SETUP_TOKEN=paste-a-random-value-here
   APP_SECRET=paste-a-different-random-value-here
   CRON_SECRET=paste-a-third-random-value-here
   ```

   Keep this file private and back it up (see [Backups](#backups)). Never
   commit it.

3. Start everything:

   ```bash
   docker compose up -d
   ```

   The first start builds the image, which takes a few minutes. It starts
   Postgres, the app and a small helper that runs background jobs.

4. Open http://localhost:3000 (or `http://<server>:3000`). You land on
   `/setup`. Fill in your organisation, support email address and your own
   admin account, and paste the `SETUP_TOKEN` value into **Setup token**.

Once the first admin exists, `/setup` closes for good. Everyone else is
invited from **Settings → Users**.

**Settings → Status** lists each integration (database, email, file storage,
AI, background jobs, secrets, sign-in rate limits), whether it works and how to
fix it. Check it after every change.

### Putting it on a real address

For anything beyond a trial, put a reverse proxy with HTTPS (Caddy, nginx,
Traefik) in front of port 3000, then add to `.env`:

```
APP_URL=https://helpdesk.example.com
TRUSTED_PROXIES=172.18.0.2
```

`APP_URL` is used in sign-in links and links in emails, so it must be the
address people type. For `TRUSTED_PROXIES`, see
[Sign-in rate limits](#sign-in-rate-limits-and-the-clients-ip-address).
Run `docker compose up -d` again after any change to `.env`.

## Environment variables

Secrets and deployment settings come from environment variables; everything
else (organisation name, support address, AI provider and key, business hours,
SLAs, workflows) is set in the app and stored in the database. AI keys are
never environment variables: add them in **Settings → AI**, where they're
stored encrypted.

With Docker Compose, put any of these in `.env`. `docker-compose.yml` passes
on the ones listed in its `app` section; add a line there for any other.

### Required

| Variable | What it does | When it's missing |
| --- | --- | --- |
| `DATABASE_URL` | Postgres connection, e.g. `postgres://user:password@host:5432/unseat`. Docker Compose sets it for you. | The app starts, but only `/setup` works, and it explains what to connect. |

### Strongly recommended

| Variable | What it does | When it's missing |
| --- | --- | --- |
| `APP_SECRET` | Encrypts stored AI keys and signs sign-in sessions. 32+ random characters. | The app makes one up and stores it in the database, and shows a banner until you set your own. When you do set it, stored keys are re-encrypted with it automatically. Once set, don't change it: the saved AI key becomes unreadable (enter it again) and everyone is signed out. |
| `CRON_SECRET` | Password for the background job route. See [Background jobs](#background-jobs). | No SLA warnings, breaches or escalations, and failed AI or workflow steps are never retried. Status shows it red. |
| `APP_URL` | The public address, e.g. `https://helpdesk.example.com`. | Docker Compose defaults to `http://localhost:3000`. Elsewhere, links fall back to the address of the request. Detected automatically on Vercel. |
| `SETUP_TOKEN` | Must be typed into `/setup` to create the first admin. | Anyone who reaches `/setup` before you can claim the install. Set it whenever the server is reachable from the internet. |
| `RESEND_API_KEY` | Sends email through Resend, and reads incoming email. Use a key with **Full access**: receiving needs a key that can read received emails, and sending-only keys can't, per Resend's description. | No email goes out: no replies, sign-in links, invites or alerts. Password sign-in still works. |
| `RESEND_WEBHOOK_SECRET` | Checks that incoming-email webhooks really come from Resend. | Incoming email is refused, so no tickets arrive by email. |

### File storage

| Variable | What it does | When it's missing |
| --- | --- | --- |
| `BLOB_DRIVER` | `local` stores files on disk. Docker Compose sets it, with the files on the `appdata` volume. | See below. |
| `BLOB_LOCAL_DIR` | Where `local` files go. Default `.data/blob` (inside the container: `/app/.data/blob`). | The default. |
| `BLOB_READ_WRITE_TOKEN` | Uses Vercel Blob instead. Set by the Vercel Blob integration. | |

With neither `BLOB_DRIVER=local` nor a Vercel Blob token, email still becomes
tickets, but attachments and the original email files are skipped. Status shows
file storage as off.

### Optional

| Variable | What it does | Default |
| --- | --- | --- |
| `TRUSTED_PROXIES` | The proxies in front of the app, so sign-in limits apply per visitor. See [below](#sign-in-rate-limits-and-the-clients-ip-address). | Not set: one shared sign-in limit. |
| `CLIENT_IP_HEADER` | A header your proxy sets to the visitor's address. Same section. | Not set. |
| `STRICT_SECRETS` | `1` refuses to start without `APP_SECRET`, instead of using the stored fallback. | Off. |
| `SUPPORT_EMAIL` | Sender address used only if none was saved in the app. | The support address from `/setup`. |
| `DATABASE_URL_UNPOOLED` | Neon only: a direct connection for migrations. Set by the Neon integration. | `DATABASE_URL`. |
| `EMAIL_DRIVER` | `capture` writes outgoing email to files instead of sending it (demos and testing). `resend` forces Resend. | Resend when `RESEND_API_KEY` is set. |
| `EMAIL_OUTBOX_DIR` | Where `capture` writes email. | `.data/outbox` |
| `AI_PROVIDER` | `mock` uses a built-in fake AI that needs no key (demos and testing only). | The provider chosen in Settings → AI. |
| `ALLOW_DEV_INBOUND` | `1` turns on `/api/dev/inbound`, which accepts test emails without Resend. Demos only: anyone who can reach it can create tickets. | Off. |

Set by the platform, never by you: `NODE_ENV`, `PORT` and `HOSTNAME` (set in
the image), and `VERCEL`, `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_BRANCH_URL`,
`VERCEL_PROJECT_PRODUCTION_URL` (set by Vercel).

## Database migrations

The container updates the database itself every time it starts
(`node db/migrate.mjs`, then the server). Already-applied changes are skipped,
and each one runs all-or-nothing, so a failure leaves the database as it was.

Several containers starting at once is safe: they take turns using a database
lock, and the later ones find nothing left to do. You never need to run
migrations by hand. If you'd rather run them as a separate step, the same
command works anywhere the image runs:

```bash
docker compose run --rm app node db/migrate.mjs
```

Unseat is built and tested on Postgres 16, which is what Docker Compose runs.

## Background jobs

SLA warnings, breaches and escalation emails, and retries of anything that
failed (AI steps, workflows, notifications), happen in one route that something
outside the app has to call regularly:

```
POST https://helpdesk.example.com/api/internal/sweep
Authorization: Bearer <CRON_SECRET>
```

Call it every 5 to 15 minutes. Calling it twice, or from two schedulers at
once, is safe. It answers `401` with the wrong secret and `503` when
`CRON_SECRET` isn't set. Pick one way to call it:

**Docker Compose (already done).** The `sweep` service in `docker-compose.yml`
calls it every 10 minutes once `CRON_SECRET` is in `.env`.

**Cron on the host.** Add a line with `crontab -e`:

```
*/10 * * * * curl -fsS -X POST -H "Authorization: Bearer YOUR_CRON_SECRET" https://helpdesk.example.com/api/internal/sweep > /dev/null
```

**Azure Container Apps job.** A scheduled job that runs `curl`
(the schedule is in UTC):

```bash
az containerapp job create \
  --name unseat-sweep --resource-group <group> --environment <environment> \
  --trigger-type Schedule --cron-expression "*/10 * * * *" \
  --replica-timeout 300 --replica-retry-limit 0 \
  --image curlimages/curl:8.17.0 --cpu 0.25 --memory 0.5Gi \
  --secrets cron-secret=<CRON_SECRET> \
  --env-vars CRON_SECRET=secretref:cron-secret \
  --command sh -c \
  --args 'curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://<your-app>/api/internal/sweep'
```

**GitHub Actions.** Add `UNSEAT_URL` and `CRON_SECRET` as repository secrets,
then commit `.github/workflows/sweep.yml` in a private repository of your own.
GitHub runs schedules at most every 5 minutes and sometimes late, so this
suits low volume best:

```yaml
name: Unseat sweep
on:
  schedule:
    - cron: "*/15 * * * *"
jobs:
  sweep:
    runs-on: ubuntu-latest
    steps:
      - run: curl -fsS -X POST -H "Authorization: Bearer ${{ secrets.CRON_SECRET }}" "${{ secrets.UNSEAT_URL }}/api/internal/sweep"
```

## Email with Resend

Unseat sends and receives email through Resend.

### Sending

1. In Resend, add and verify your domain (Resend shows the DNS records to add).
   Resend suggests a subdomain such as `support.example.com`.
2. Create an API key with **Full access** and set it as `RESEND_API_KEY`.
   Receiving needs a key that can read received emails; sending-only keys
   can't, per Resend's description of them ("Can only send emails").
3. In **Settings → General**, set the support address to an address on that
   verified domain, e.g. `help@support.example.com`. Replies go out from it.

### Receiving

1. Choose where customers write to:
   - **Your own domain.** In Resend, turn on receiving for the domain and add
     the MX record it shows. **If the domain already receives email**
     (Microsoft 365, Google Workspace), don't touch its MX records: use a
     subdomain such as `support.example.com` instead, and add the MX record
     there. Your existing mailboxes keep working. You can also forward a
     mailbox you already have (e.g. `help@example.com`) to the subdomain address.
   - **No DNS changes, for testing.** Every Resend account has a receiving
     address ending in `.resend.app` (Emails → Receiving).
2. In Resend, go to **Webhooks → Add Webhook**:
   - URL: `https://helpdesk.example.com/api/inbound/email`
   - Event: `email.received`
3. Open the new webhook, copy its signing secret, and set it as
   `RESEND_WEBHOOK_SECRET`.
4. Make the support address in **Settings → General** the address customers
   write to.

The webhook needs a public HTTPS address. For a trial at home, a tunnel
(Cloudflare Tunnel, ngrok) to port 3000 works. Without any of this you can
still try the app with the demo data from `/setup`.

## File storage

Attachments and the original email files (`.eml`) are stored outside the
database.

- **Local disk** (`BLOB_DRIVER=local`). The Docker Compose default. Files go
  to `/app/.data/blob` in the container, on the `appdata` volume, so they
  survive restarts and upgrades. Back the volume up with the database.
- **Vercel Blob** (`BLOB_READ_WRITE_TOKEN`). Used on Vercel.
- **Azure Blob Storage** is planned for v1.5. Until then, on Azure, mount an
  Azure Files share at `/app/.data` and use `BLOB_DRIVER=local`.

Without file storage, email still becomes tickets with their text, but
attachments and original emails are dropped and can't be recovered later.

### Attachment limits

Files agents attach to replies and notes are checked on the server:

- Up to **10 MB per file**, **25 MB per message** and 20 files per message.
- Files that can run code are refused: `exe`, `msi`, `bat`, `cmd`, `com`,
  `scr`, `ps1`, `vbs`, `js`, `jar`, `dll`, `sys`, `lnk`, `hta`, `html` and
  `htm` (checked by name and by type). The same kinds in received email are
  kept, but only offered as a download, with a warning.
- A file uploaded but never sent is deleted after 24 hours by the
  [background sweep](#background-jobs).

**Behind your own reverse proxy**, let request bodies of at least 11 MB
through, or uploads near the 10 MB limit fail. nginx allows only 1 MB by
default, so add this to the `server` (or `location`) block for Unseat:

```
client_max_body_size 11m;
```

Caddy and Traefik don't limit request size unless you've configured them to.
Unseat itself accepts request bodies up to 11 MB (a 10 MB file plus the
form around it); there's nothing to set in the app. On Vercel, files go
straight from the browser to Vercel Blob, so no request size setting matters
there (the 10 MB and 25 MB limits still apply).

## Backups

Back up three things: the database, the files volume, and your `.env` (without
`APP_SECRET`, saved AI keys can't be decrypted).

Database, from the folder with `docker-compose.yml`:

```bash
docker compose exec -T db pg_dump -U unseat -Fc unseat > unseat-$(date +%F).dump
```

Files:

```bash
docker compose cp app:/app/.data ./unseat-data-$(date +%F)
```

Run both on a schedule (for example nightly from cron) and copy the results
off the server.

To restore the database into a fresh install:

```bash
docker compose up -d db
docker compose exec -T db pg_restore -U unseat -d unseat --clean --if-exists < unseat-2026-12-01.dump
docker compose up -d
```

On Azure, Flexible Server takes automatic backups; set the retention you need.

## Upgrading

```bash
git pull
docker compose up -d --build
```

The new container applies any database changes when it starts. Take a backup
first. Read the release notes for anything that needs a new environment
variable; **Settings → Status** also shows what's missing.

## Azure Container Apps

The same image runs on Azure Container Apps. An outline (a Bicep template
that sets all of this up is planned for v1.5):

1. **Image.** Build it and push it to Azure Container Registry
   (`az acr build --registry <registry> --image unseat:<version> .`).
2. **Database.** Azure Database for PostgreSQL Flexible Server, version 16.
   Set `DATABASE_URL` with `?sslmode=require` on the end.
3. **App.** A container app from the image, with external ingress on target
   port 3000. Add the secrets (`APP_SECRET`, `CRON_SECRET`, `SETUP_TOKEN`,
   `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `DATABASE_URL`) as container app
   secrets and reference them from environment variables. Also set
   `APP_URL` to the app's address and `TRUSTED_PROXIES=1`. If you use Key
   Vault, reference the secrets from Key Vault; the app only ever sees
   environment variables.
4. **Health probes.** Point liveness and readiness at `/api/health`.
5. **Files.** Mount an Azure Files share at `/app/.data` and set
   `BLOB_DRIVER=local` (Azure Blob Storage support is planned for v1.5).
6. **Background jobs.** The scheduled job in
   [Background jobs](#background-jobs).
7. **Email.** Point the Resend webhook at the app's address.

Migrations run when each replica starts; several replicas starting at once is
safe.

## Sign-in rate limits and the client's IP address

Unseat limits sign-in attempts per visitor (10 password attempts and 5 sign-in
links a minute). To tell visitors apart it needs each request's real IP
address, and the only place that address can come from is whatever sits in
front of the app.

Any visitor can send an `X-Forwarded-For` header claiming to be anyone, so
Unseat never believes that header on its own. You tell it who to believe:

| Variable | What it means |
| --- | --- |
| `TRUSTED_PROXIES` | The proxies in front of the app. A hop count (`1` = one proxy that adds the visitor's address), proxy addresses or ranges (`10.0.0.5, 10.1.0.0/16`), or both (`1, 10.1.0.0/16`). Unseat reads `X-Forwarded-For` from the right and skips them. |
| `CLIENT_IP_HEADER` | A header your proxy sets to the visitor's address, replacing anything the visitor sent (for example `cf-connecting-ip`). Checked first. |

If neither is set (and you're not on Vercel), every visitor shares one
limit. That's safe, but one person's failed attempts can lock everyone out of
sign-in for a minute. **Settings → Status** shows a warning while that's the
case, and the server logs it once at start-up.

Only set these when visitors can reach the app **only** through those
proxies. If the app is also reachable directly, a visitor can skip the proxy
and send their own headers.

### Vercel

Nothing to set. Unseat uses the address Vercel itself puts in
`x-vercel-forwarded-for`.

### Azure Container Apps

```
TRUSTED_PROXIES=1
```

The Container Apps ingress adds the visitor's address to the right of
`X-Forwarded-For`, after anything the visitor sent, so the rightmost address
is the real one. Keep ingress as the only way in (no public IP on the
container itself).

### Docker behind a reverse proxy (Caddy, nginx, Traefik)

Set `TRUSTED_PROXIES` to your proxy's address as the app sees it, for
example the proxy container's address on the Docker network:

```
TRUSTED_PROXIES=172.18.0.2
```

Make sure the proxy adds to `X-Forwarded-For` (Caddy and Traefik do by
default; in nginx use `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`),
and don't publish the app's own port to the internet, only the proxy's.

If your proxy (or a CDN such as Cloudflare) sets a single trusted header
instead, use that:

```
CLIENT_IP_HEADER=cf-connecting-ip
```

### Docker with no proxy in front

The app can't see visitors' addresses, so sign-in limits are shared (the
warning above). For anything beyond a trial, put a reverse proxy in front and
set `TRUSTED_PROXIES` as above.
