# Unseat

**Unseat your helpdesk. $0 per seat.**

Unseat is an open-source helpdesk for IT teams. Requests arrive by email. The AI sorts each ticket, answers the ones your knowledge base covers, and hands the rest to your team with a draft reply. Bring your own OpenAI or Anthropic key, or run it with no AI at all. MIT licensed: every agent you add is free.

![The Unseat inbox](docs/screenshots/step4-inbox-light.png)

## What it does

- **Email in, email out.** Each new email opens a ticket. Replies thread onto the right ticket by their email headers or the `[#123]` in the subject. Agents can answer from the app or straight from their mail client.
- **AI triage you can see.** The AI sets category, priority and any field you mark as AI-fillable, writes a one-line summary, and either drafts a reply or (only if an admin turns on auto-send, and only above the confidence threshold) answers from a published knowledge base article. Every step is logged on the ticket with its model, time taken and tokens. The AI cost report turns tokens into dollars, using prices you can edit in Settings › AI.
- **Custom fields.** Ten field types, from dropdowns to dates. Every field, built-in or custom, can be filtered, reported on and used in rules. Mark a field as **Personal data** and its values stay out of Power BI and other reporting tools unless an admin shares personal data ([details](docs/reporting-views.md#the-personal-data-flag-on-custom-fields)).
- **Workflows.** "When a ticket is created, if the subject contains VPN, then tag it and assign Sam." Check a rule against recent tickets before you save it. Rules run once per event, even when a job is retried.
- **SLAs.** Response and resolution targets per priority, measured in business hours. Tickets warn at 75% of the target, and breaches escalate to the assignee and then to admins, each exactly once.
- **Reports.** Volume, backlog by age, workload, first response and resolution times, AI-resolved rate, SLA compliance and AI cost, broken down by any field, exportable as CSV. Read-only SQL views (`reporting.*`) let Power BI or Metabase connect directly.
  Power BI: [connect it](docs/power-bi.md) in a few clicks from Settings › Reporting, start from the [starter model](integrations/powerbi/README.md), or [build the model yourself](docs/power-bi-model-guide.md).
- **Knowledge base.** Markdown articles with full-text search. Published articles get a public link the AI can cite.

## What the AI may and may not do

- It may set ticket fields, write summaries, drafts and internal notes, and, only with admin auto-send on, send a reply grounded in a published article.
- It never changes users, settings, workflows or other tickets.
- Email content is treated as untrusted data: it's delimited in prompts, HTML is sanitized before display, and instructions inside an email are never followed.
- Your AI key is encrypted at rest (AES-256-GCM) and never sent to the browser. Only its last four characters are shown.

## Deploy

### Vercel (try it in a few minutes)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fw00tw00t111%2Funseat&project-name=unseat&repository-name=unseat&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%2C%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%2C%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22resend%22%2C%22productSlug%22%3A%22resend-email%22%7D%5D)

The button clones this repo and connects Neon (Postgres), Vercel Blob and Resend. No environment variables to type. When the deploy finishes, open the URL and `/setup` walks you through the rest: your organisation and first admin, then your AI key and background jobs. Set your support address in Settings › General.

Two settings are worth adding afterwards, both explained on the setup page:

- `SETUP_TOKEN`, so nobody else can claim a fresh public install before you do.
- `CRON_SECRET`, which turns on background work: SLA warnings and escalations, and retries of failed jobs.

Vercel Hobby is for personal, non-commercial use, which is fine for a trial. Company use needs Vercel Pro, or run Unseat in your own cloud.

### Docker and Azure Container Apps

```bash
git clone https://github.com/w00tw00t111/unseat.git
cd unseat
docker compose up -d
```

Then open http://localhost:3000. The app runs its database migrations on start and sends you to `/setup`.

[docs/self-hosting.md](docs/self-hosting.md) covers every environment variable, email setup with Resend, scheduling the background sweep, file storage, backups, upgrades, reverse proxies and an Azure Container Apps outline.

## Who signs in

| Role | Can |
| --- | --- |
| **Admin** | Everything: settings, users, fields, workflows, SLAs, AI |
| **Agent** | Work tickets, write knowledge base articles, view reports |
| **Requester** | Email in. Requesters never sign in; there's no portal yet |

New users join by admin invite only.

## Develop

You need Node 24 and a Postgres 16 database (`docker compose up db` starts one).

```bash
npm install
cp .env.example .env.local   # point DATABASE_URL at your Postgres
npm run db:migrate
npm run dev
```

With `AI_PROVIDER=mock`, `EMAIL_DRIVER=capture` and `BLOB_DRIVER=local`, everything runs offline: a keyless mock AI, emails written to files, attachments on disk.

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the dev server |
| `npm test` | Unit tests |
| `npm run test:db` | Tests against a real Postgres (set `TEST_DATABASE_URL`) |
| `npm run e2e` | Browser tests against a production build (set `E2E_DATABASE_URL`) |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | Lint |
| `npm run db:generate` | Create a SQL migration after changing `lib/db/schema` |
| `npm run db:migrate` | Apply pending migrations |

### How the code is organised

- `app/`: pages and routes. Background work runs only through `/api/internal/*`, protected by `CRON_SECRET`, so any scheduler can drive it.
- `lib/services/`: all business logic. Pages, server actions, the email webhook, workflows and the AI pipeline call services; nothing else touches the database.
- `lib/auth/can.ts`: every permission check, in one place.
- `lib/ai/`, `lib/workflows/`, `lib/sla/`, `lib/reports/`, `lib/fields/`: the feature engines.
- `lib/adapters/`: email and file storage behind small interfaces, so the same code runs on Vercel and in Docker.
- `db/migrations/`: plain SQL, applied in order under an advisory lock, safe to run twice.

Every ticket change writes a `ticket_events` row, so the history is complete from day one. The reasons behind the design choices are in [docs/decisions.md](docs/decisions.md).

## Built in public

Unseat is built step by step in public at [justcommitit.com](https://justcommitit.com). Each step is a commit with a message that explains why, and the decisions log keeps the reasoning.

## License

[MIT](LICENSE)
