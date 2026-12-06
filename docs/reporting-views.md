# Reporting views: Unseat data in Power BI, Metabase or Excel

The Reports page (`/reports`) covers the everyday questions. When you want
your own dashboards, connect a BI tool straight to the database through
read-only reporting views.

- **Two schemas.**
  - `reporting` is safe to share: ticket times, SLA results, AI cost,
    departments, custom fields. No requester names or addresses, no message
    text, no AI summaries, no passwords or keys.
  - `reporting_pii` holds the personal data: requester names and email
    addresses, AI summaries, message text, and custom fields marked
    **Personal data**. The reporting login can read it only after an admin
    shares it.
- **A separate read-only login** reads the views. It's named after your
  database, `unseat_reporting_<database>` (for example
  `unseat_reporting_unseat` or `unseat_reporting_neondb`). It can't see the
  app's own tables (users, settings, messages) and can't change anything.
- **The migrations create the views**, so they're always there and up to
  date. Upgrading Unseat updates them. New columns are only ever added at
  the end and nothing is renamed or removed, so a report built on them keeps
  working.

For Power BI, read [Power BI and Unseat](power-bi.md) next: it covers each
kind of install, and there's a ready-made starter model.

## 1. Turn on reporting access

An admin does this once, in **Settings › Reporting**.

1. Click **Create reporting access**. Unseat creates the reporting login
   (`unseat_reporting_<database>`) with a long random password and shows the password **once**: this
   is the only time you'll see it. Click **Copy password** and paste it into
   Power BI or a password manager. Unseat doesn't keep it.
2. The page shows the connection details to type into your BI tool:
   **Server**, **Database**, **User** and **SSL**, each with a copy button.
   On Vercel with Neon the server is the direct (unpooled) host, which BI
   tools need.
3. That's it: the login can read every `reporting` view.

The status at the top shows whether access is set up, whether personal data
is shared, when the password was last set and when it expires.

**Rotate password.** Set a new password if the old one leaked or someone
who knew it left. The old one stops working at once, and Power BI fails to
refresh until you enter the new one (Desktop: File › Options and settings ›
Data source settings; Power BI service: the semantic model's settings, Data
source credentials). Tick **Expires in 90 days** if you want the new
password to stop working on its own.

**Share personal data.** Turns on the `reporting_pii` views for the
reporting login. The confirmation lists exactly what becomes visible: AI
summaries and each ticket's requester name and email; everyone's name,
email and role; the text of every message, internal notes included; the
full ticket history; and the values of custom fields marked as personal
data. **Stop sharing** turns it off again, and Power BI reports that load
those views fail on their next refresh. Both are recorded in the admin
audit log.

**Remove access.** Deletes the login. Reports that use it stop refreshing.

### If Unseat can't create the login

Creating a login needs a database user that may create roles. **App can
manage logins** in the status says whether yours can. Neon's default user,
the Docker database and the Azure server admin usually can. If it can't,
the page shows a **Set it up by hand** section with the SQL to run as the
database server's admin, with your database name filled in, and a **Copy
SQL** button: copy it from there. The exact login name is always shown in
the **User** row of Settings › Reporting; use that one. For a plain
lowercase database name the login is just `unseat_reporting_` plus the
name (`unseat_reporting_unseat`, `unseat_reporting_neondb`), and the SQL
below is for a database named `unseat`. If the name had capitals or other
characters, or is too long for Postgres (63 characters), a short code is
added at the end (for example `unseat_reporting_acme_it_1a2b3c4d`), so two
databases such as `Acme-IT` and `acme_it` never share a login.

Replace the placeholder with a long random password. The
`alter default privileges` lines only cover views created by the user that
runs them, so if you run this as a server admin rather than as the database
user Unseat itself uses (the one in `DATABASE_URL`), add
`for role <that user>` after `alter default privileges` (the page does this
for you):

```sql
create role unseat_reporting_unseat login password 'choose-a-long-password';
grant connect on database unseat to unseat_reporting_unseat;
grant usage on schema reporting to unseat_reporting_unseat;
grant select on all tables in schema reporting to unseat_reporting_unseat;
-- So views added by future upgrades can be read too:
alter default privileges in schema reporting grant select on tables to unseat_reporting_unseat;
-- Safety rails:
alter role unseat_reporting_unseat set default_transaction_read_only = on;
alter role unseat_reporting_unseat set statement_timeout = '120s';
alter role unseat_reporting_unseat connection limit 10;
```

To share personal data by hand:

```sql
grant usage on schema reporting_pii to unseat_reporting_unseat;
grant select on all tables in schema reporting_pii to unseat_reporting_unseat;
alter default privileges in schema reporting_pii grant select on tables to unseat_reporting_unseat;
```

To stop sharing, revoke the same:

```sql
revoke select on all tables in schema reporting_pii from unseat_reporting_unseat;
revoke usage on schema reporting_pii from unseat_reporting_unseat;
alter default privileges in schema reporting_pii revoke select on tables from unseat_reporting_unseat;
```

Where to run it:

- **Vercel + Neon:** in the Neon console, open the SQL Editor on your
  database and paste the SQL.
- **Docker (`docker compose up`):** run `docker compose exec db psql -U unseat unseat`,
  then paste.
- **Azure Database for PostgreSQL:** connect with `psql` or Azure Data Studio
  as the server admin and paste.

To check that it worked, sign in as the reporting login and run:

```sql
select count(*) from reporting.tickets;   -- works
select email from public.users;           -- ERROR: permission denied
```

## 2. Connect your tool

You'll need the details from Settings › Reporting: the server (host and
port `5432`), the database, the user (`unseat_reporting_<database>`) and the password. SSL
is required, except for a local Docker database.

- **Power BI Desktop:** see [Power BI and Unseat](power-bi.md). In short:
  Get data, PostgreSQL database, *Import*, *Database* credentials, then pick
  the `reporting` views.
- **Metabase:** go to Admin, Databases, Add database, PostgreSQL. Fill in
  the details, then under *Schemas* choose *Only these* and enter
  `reporting` (add `reporting_pii` if personal data is shared and you need
  it).
- **Excel (Windows):** choose Data, Get Data, From Database, From PostgreSQL
  Database. Recent Excel versions include the driver; older ones need the
  Npgsql driver. For a one-off, the *Export CSV* buttons on `/reports` are
  quicker.

## 3. What's in the views

All times are `timestamptz` in UTC. Durations are in seconds. Columns
ending in `_date_local` are dates in your organisation's time zone
(Settings › General), the same days the Reports page uses; group by those
and your days match `/reports`.

The default `reporting` schema:

| View | One row per | Use it for |
| --- | --- | --- |
| `tickets` | ticket | Almost everything: status, times, SLA, AI, reply counts |
| `ticket_events` | change to a ticket | History: created, resolved, reopened, breaches, merges |
| `sla_results` | ticket and SLA target | Met, breached, running or paused, and time to spare |
| `ai_runs` | AI step | Tokens, time taken and cost per model |
| `kb_citations` | article cited by an AI answer | Which articles the AI uses, and which close tickets |
| `ticket_links`, `ticket_merges` | link, merge | Parent, duplicate, split and merge relationships |
| `ticket_custom` | ticket | Custom fields as typed columns (see below) |
| `custom_fields_flat` | custom field value | Custom fields as rows: best for multi-select fields |
| `agents`, `teams`, `team_members` | agent, department, membership | Names to slice by |
| `sla_policies`, `kb_articles` | policy, article | Names to slice by |
| `custom_field_definitions`, `custom_field_options` | field, option | Field labels, types and option labels |
| `ai_model_prices` | model | The prices behind `ai_runs.cost_usd` |
| `dates` | day | A date table for Power BI |
| `install` | (one row) | This install's id, name and time zone |

The `reporting_pii` schema, once personal data is shared: `tickets` (AI
summary, requester name and email, and the subject, by `ticket_id`), `requesters` (everyone's
name and email), `messages` (message text), `ticket_events` (full history),
`ticket_custom` and `custom_fields_flat` (with the personal data fields).
`messages` can be large; in Power BI, filter it by date in Power Query
before loading it.

Two things in the default views are trimmed on purpose:

- `tickets.subject` is empty for confidential tickets, because an HR exit
  usually names the person in its subject.
- `ticket_events.meta` keeps only structural keys (ids, ticket numbers,
  states, SLA targets, token counts and the like). Keys that can hold free
  text, an address or a name are dropped, and so are the old and new values
  of changes that can be personal data (recipients, the AI summary, the
  requester, fields marked Personal data). `reporting_pii.ticket_events`
  has the full rows.

Every column is described in the [column reference](#column-reference) at
the end.

### Custom fields

`reporting.ticket_custom` has one row per ticket and one typed column per
custom field, named `cf_` plus the field's key:

| Field type | Columns |
| --- | --- |
| Text, Long text, Link | `cf_<key>` text |
| Number | `cf_<key>` whole number |
| Decimal | `cf_<key>` decimal |
| Checkbox | `cf_<key>` true or false |
| Date | `cf_<key>` date |
| Dropdown | `cf_<key>` (the stored value) and `cf_<key>_label` (the label people see) |
| Multi-select | `cf_<key>`: the chosen labels joined with `; ` |
| Agent | `cf_<key>` (the agent's id) and `cf_<key>_name` |

Adding a field adds its column at the end the moment you save it. Archiving
a field keeps its column. A value that doesn't fit the type (only possible
with old or hand-edited data) shows as empty instead of breaking the view.

`reporting.custom_fields_flat` has the same values as rows: one per ticket
per field (one per chosen value for a multi-select), with the value and its
label. Slice by a multi-select field with this one.

### The "Personal data" flag on custom fields

Each custom field has a **Personal data** flag (Settings › Fields). Turn it
on for fields that hold information about a person, such as a phone number
or a home address. A flagged field:

- keeps its column in `reporting.ticket_custom`, but the column is always
  empty there;
- is left out of `reporting.custom_fields_flat`;
- has its changes hidden in `reporting.ticket_events` (the old and new
  values are empty);
- has its real values in the `reporting_pii` versions of those views,
  which the reporting login reads only when an admin shares personal data.

Long text fields start with the flag on, because people paste anything into
them; every other type starts with it off. Admins can change it on any field
at any time, and existing Power BI reports keep working: the columns stay
the same, only their values appear or disappear.

The flag only decides what BI tools see. Inside Unseat, agents see the
field as before, and the CSV exports on `/reports` (signed-in agents only)
are unchanged.

## 4. The same numbers as the Reports page

These follow the definitions in `lib/reports/metrics.ts`. "In range" means
`from <= time < to`. On the Reports page, days (for "Last 30 days" and for
each point on a chart) start at midnight in the organisation's time zone,
set in Settings › General; the `*_date_local` columns use the same days.

The Power BI starter model has these numbers as measures, and the
[model guide](power-bi-model-guide.md) shows each measure next to its
definition.

### Merged tickets and runbook tasks

When an agent merges duplicates, the merged tickets (the secondaries) are
closed and point at the ticket they were merged into. They aren't separate
issues, so every number on the Reports page leaves them out: filter with
`where not is_merged`. Merges are counted on their own as "Tickets merged".
Two things still count merged tickets, because they really happened: SLA
breaches a ticket had before it was merged, and AI cost. Split and cloned
tickets are real new issues and always count. On the Reports page, the
"Merged tickets" filter under More filters can include them (`merged=any`,
raw inbound volume) or show only them (`merged=yes`); the report builder,
saved reports and wallboards have the same filter (stored as
`includeMerged` / `isMerged`).

HR runbook task tickets are a runbook's internal steps, so the Reports page
leaves them out too: filter with `where not is_runbook_task`. The runbook
ticket itself (the request) still counts.

```sql
-- Tickets created per day, in your organisation's time zone.
-- Merged tickets and runbook tasks are left out, like on the Reports page.
select e.created_date_local as day, count(*)
from reporting.ticket_events e join reporting.tickets t on t.id = e.ticket_id
where e.type = 'created' and not t.is_merged and not t.is_runbook_task
group by 1 order by 1;

-- Tickets merged per day (merges that were undone later don't count)
select e.created_date_local as day, count(*)
from reporting.ticket_events e join reporting.tickets t on t.id = e.ticket_id
where e.type = 'merged_into' and not t.is_runbook_task
  and not exists (select 1 from reporting.ticket_events u
                  where u.ticket_id = e.ticket_id and u.type = 'unmerged' and u.created_at > e.created_at)
group by 1 order by 1;

-- Median and p90 first response, in hours
select percentile_cont(0.5) within group (order by first_response_seconds) / 3600 as median_h,
       percentile_cont(0.9) within group (order by first_response_seconds) / 3600 as p90_h
from reporting.tickets
where first_response_at >= now() - interval '30 days' and not is_merged and not is_runbook_task;

-- Resolved by AI (deflection): resolved by the AI with no public reply from an agent
select avg(ai_resolved::int) as ai_resolved_rate
from reporting.tickets
where status in ('resolved', 'closed') and resolved_at >= now() - interval '30 days'
  and not is_merged and not is_runbook_task;

-- First response SLA compliance
select avg((first_response_at is not null and first_response_at <= first_response_due_at)::int) as on_time
from reporting.tickets
where first_response_due_at is not null and not is_merged and not is_runbook_task
  and (first_response_at is not null or first_response_due_at <= now())
  and least(coalesce(first_response_at, first_response_due_at), first_response_due_at) >= now() - interval '30 days';

-- Which knowledge base articles the AI cites on tickets it resolved
select a.title, count(*) as citations
from reporting.kb_citations c
join reporting.kb_articles a on a.id = c.article_id
join reporting.tickets t on t.id = c.ticket_id
where t.ai_resolved group by 1 order by 2 desc;

-- Tickets by a custom field (a dropdown with the key device_type)
select cf_device_type_label, count(*)
from reporting.ticket_custom group by 1 order by 2 desc;
```

The full definitions:

Every ticket number below leaves out merged tickets and runbook tasks (see
above) unless the filters ask for them.

- **Created:** `created` events in the range. Split and cloned tickets count.
- **Tickets merged:** `merged_into` events in the range, leaving out merges
  that an `unmerged` event later undid. Counted whatever the merged filter.
- **Tickets split:** tickets with `created_via = 'split'` whose `created`
  event is in the range (also counted in Created).
- **First response time:** `first_response_at - created_at`, for tickets
  that got their first response in the range. Shown as the median and p90,
  with the number of tickets (n).
- **Resolution time:** `resolved_at - created_at`, for tickets resolved (or
  closed) in the range.
- **Resolved by AI:** of the tickets resolved in the range, the share with
  `resolved_by = 'ai'` and no public reply written by an agent. That's
  exactly `reporting.tickets.ai_resolved`, which counts agents' public
  replies (`agent_public_replies`) for you.
- **Reopen rate:** of the tickets with a `resolved` event in the range, the
  share with a `reopened` event after it.
- **Open tickets:** tickets that are new, open or pending right now. The date
  range doesn't apply.
- **SLA breaches:** `sla_breached` events in the range. A ticket that misses
  both targets, or misses again after being reopened, counts once per breach.
  Breaches a ticket had before it was merged into another one still count.
- **Backlog by age:** tickets that are new, open or pending right now,
  grouped by how long ago they were created. The date range doesn't apply.
- **SLA compliance:** first, take the tickets with a due date that were
  answered (or resolved), or whose due date has passed. Compliance is the
  share of those that made it in time. The range applies to whichever came
  first: the response or the due date. Merged tickets are left out of both
  sides of the share. `reporting.sla_results` has the same targets as rows,
  with a ready-made `state`.
- **AI cost:** tokens per model, times the price per million tokens set in
  Settings > AI (`reporting.ai_runs.cost_usd`). Models without a price are
  listed but left out of the total. AI runs on tickets that were later
  merged count: the money was spent.

## 5. HR Runbook numbers

Onboarding and offboarding runbooks have their own section on the Reports
page, and every number below is also a metric in the report builder. They
count runbooks, not tickets: each runbook has one runbook ticket, and that
ticket's fields (department, priority, custom fields...) filter and split
the numbers. Overdue tasks are the exception and count the task tickets.
Runbooks follow the same visibility as tickets: an agent sees the runbooks
of their departments, and a confidential runbook only if they are its
assignee or a collaborator. Admins see all.

- **Runbooks started:** runbooks started in the range. A runbook requested
  through the HR intake form counts once someone starts it.
- **Runbooks completed:** runbooks that finished in the range, with every
  task resolved or closed. Cancelled runbooks don't count.
- **Time to ready:** for onboardings started in the range, the time from
  the start to the last Day-1 task being done. Day-1 tasks are the ones the
  template marks as needed before the first day, in the template version
  the runbook started with. Onboardings still waiting on a Day-1 task aren't
  counted. Shown as the median.
- **Day-1 readiness:** of the onboardings whose start date is in the range
  and has arrived, the share whose Day-1 tasks were all done before midnight
  at the start of that day, in the runbook's time zone.
- **Access removed after the last day:** for offboardings whose cut-off is
  in the range (or, with no cut-off time, midnight at the start of the last
  day), the time from the cut-off to the "Block sign-in" task (key
  `block_signin`) being done. Done before the cut-off counts as 0. Shown as
  the median.
- **Open runbooks:** runbooks requested or in progress right now. The date
  range doesn't apply.
- **Overdue runbook tasks:** task tickets past their due time and not
  resolved or closed, right now. Split by department, a task counts under
  its department and each department above it.

Every report and the inbox can also filter and split by these ticket
fields (filter names in the Reports page address in brackets):

| Field | Values |
| --- | --- |
| Runbook kind (`runbookKind`) | `onboarding`, `offboarding`: the kind of runbook the ticket belongs to |
| Runbook state (`runbookState`) | `requested`, `active`, `complete`, `cancelled` |
| Is runbook task (`task`) | Task tickets are left out of every report unless this asks for them: `yes` (only tasks) or `any` (tasks and other tickets) |
| Created via (`createdVia`) | `email`, `agent`, `api`, `split`, `clone`, `runbook`, `intake_form` |
| Confidential (`confidential`) | `yes` or `no` |
| Due (`due`) | A task's own due time: `overdue` (past due and still open), `set` or `none`. Split by Due, tasks group by the month they're due |
| Merged tickets (`merged`) | Merged tickets are left out unless this asks for them: `any` (include them), `yes` (only merged tickets) or `no`. Split by Is merged to compare |

`reporting.tickets` has `is_runbook_task`, `runbook_id`, `due_at`,
`confidential`, `created_via` and `is_merged`, but the reporting views don't
include the runbook tables yet, so the runbook numbers themselves are on the
Reports page, in saved reports and in their CSV exports (the Runbooks
section has its own "Export CSV").

## 6. Upgrading from 0.1

Version 0.1 had three views and a login you created by hand. This version
moves personal data out of the default views, once:

| Was in `reporting.tickets` | Now |
| --- | --- |
| `requester_name`, `requester_email` | `reporting_pii.tickets` (join on `ticket_id`), or `reporting_pii.requesters` (join `requester_id` to `user_id`). `reporting.tickets.requester_domain` has the part after the @ |
| `summary` | `reporting_pii.tickets` |
| `subject` of confidential tickets | Still a column, but empty for confidential tickets (an HR exit usually names the person). `reporting_pii.tickets.subject` has every subject |
| `custom` (JSON) | `reporting.ticket_custom` (one typed column per field), or `reporting.custom_fields_flat` as before |

If a report used those columns:

1. In Settings › Reporting, click **Create reporting access** and put the
   new user and password into your BI tool (see "Your old login" below).
2. If you need names, addresses or summaries, click **Share personal data**.
3. In your report, load `reporting_pii.tickets` and relate it to
   `reporting.tickets` (`ticket_id` to `id`), or switch custom fields to
   `reporting.ticket_custom`. Then refresh.

**Your old login.** The login 0.1 asked you to create by hand,
`unseat_reporting`, keeps working for now: the upgrade re-grants the default
views to it, because recreating `reporting.tickets` drops its grants.
Personal data stays unshared until an admin shares it. Logins are now one
per database (`unseat_reporting_<database>`), because Postgres logins
belong to the whole database server: a single shared name would let one
login read every Unseat database on the same server. While the old login can
still read this database, Settings › Reporting shows a **Set up by hand
before v1.4** card. Once your reports use the new login, click **Remove old
login**: it takes the old login's access
away from this database, and deletes the login if no other database on the
server still uses it.

Two things got more exact: `ai_resolved` now leaves out tickets where an
agent replied publicly, exactly like the Reports page (0.1 could only give
an upper bound), and the `*_date_local` columns save you converting time
zones yourself.

## Column reference

Generated from `lib/reporting/catalog.ts`; a test checks it matches the
views the migrations create.

<!-- column-reference:start -->

### Default views (`reporting`)

#### `reporting.tickets`

Fact. One row per ticket. Every ticket with its built-in fields, key times, SLA state and reply counts. No requester names or addresses, no AI summary, no custom field values (those are in ticket_custom and custom_fields_flat).

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The ticket's internal id. |
| `number` | integer | The public ticket number (#123). |
| `subject` | text | The subject line. Empty for confidential tickets, whose subject often names a person (reporting_pii.tickets has it). |
| `status` | text | new, open, pending, resolved or closed. |
| `priority` | text | low, normal, high or urgent. |
| `category` | text | The category, if set. |
| `channel` | text | Where the ticket came from: email, teams or slack. |
| `tags` | text[] | Tags as a Postgres array (good for Metabase and SQL). |
| `tags_text` | text | The same tags joined with "; " (use this one in Power BI). |
| `requester_id` | uuid | Who asked, as an id only. Names and addresses are in reporting_pii.requesters. |
| `requester_domain` | text | The part of the requester's address after the @, lowercased. Lets you group by client company. |
| `assignee_id` | uuid | The assigned agent. Null means unassigned. Joins to agents.user_id. |
| `assignee_name` | text | The assigned agent's name. |
| `team_id` | uuid | The department the ticket belongs to. Joins to teams.id. |
| `team_name` | text | The department's name. |
| `ai_state` | text | The AI's progress: none, pending, running, done, failed or skipped. |
| `resolved_by` | text | Who resolved it: agent, ai, or null. |
| `created_at` | timestamptz | When the ticket was created (UTC). |
| `updated_at` | timestamptz | When anything on the ticket last changed (UTC). |
| `first_response_at` | timestamptz | The first public reply to the requester by an agent or the AI (UTC). |
| `resolved_at` | timestamptz | The latest time it was resolved (UTC). |
| `created_date_local` | date | The creation date in the organisation's time zone (Settings, General). Join the dates table here. |
| `resolved_date_local` | date | The resolved date in the organisation's time zone. |
| `first_response_seconds` | bigint | Seconds from creation to the first response. |
| `resolution_seconds` | bigint | Seconds from creation to the latest resolve. |
| `is_open` | boolean | True when the status is new, open or pending. |
| `sla_policy_id` | uuid | The SLA policy applied to the ticket. Joins to sla_policies.id. |
| `first_response_due_at` | timestamptz | When the first response is due, for the current cycle. |
| `resolution_due_at` | timestamptz | When the resolution is due, for the current cycle. |
| `first_response_warn_at` | timestamptz | When the first response warning fires. |
| `resolution_warn_at` | timestamptz | When the resolution warning fires. |
| `first_response_breached` | boolean | True when the first response target was missed. |
| `resolution_breached` | boolean | True when the resolution target was missed. |
| `sla_paused_seconds` | integer | Total seconds the SLA clock has been paused (for example while pending). |
| `sla_paused_at` | timestamptz | Set while the SLA clock is paused right now. |
| `reopen_count` | integer | How many times the ticket was reopened. |
| `agent_public_replies` | integer | How many public replies agents wrote to the requester. A count only, no text. |
| `ai_public_replies` | integer | How many public replies the AI sent to the requester. |
| `ai_resolved` | boolean | True when resolved_by is ai and no agent replied publicly: the Reports page's "Resolved by AI". Check the status is resolved or closed too. |
| `merged_into_id` | uuid | For a duplicate merged into another ticket: that ticket's id. |
| `merged_into_number` | integer | For a merged ticket: the number of the ticket it was merged into. |
| `merged_at` | timestamptz | When it was merged. |
| `is_merged` | boolean | True for a duplicate merged into another ticket. The Reports page leaves these out. |
| `created_via` | text | How the ticket came to exist: email, agent, api, split, clone, runbook or intake_form. |
| `is_runbook_task` | boolean | True for an HR runbook's task ticket (an internal step). The Reports page leaves these out. |
| `runbook_id` | uuid | The HR runbook the ticket belongs to (the runbook ticket or one of its tasks). |
| `due_at` | timestamptz | A task's own due time, if set. |
| `confidential` | boolean | True for a confidential ticket (shown in the app only to its assignee, collaborators and admins). |
| `first_response_date_local` | date | The first response date in the organisation's time zone. |
| `first_response_due_date_local` | date | The first response due date in the organisation's time zone. |
| `resolution_due_date_local` | date | The resolution due date in the organisation's time zone. |

#### `reporting.ticket_events`

Fact. One row per change to a ticket. The full history of every ticket, in the order it happened. Values that can be personal data are null here; reporting_pii.ticket_events has them.

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The event's id. |
| `ticket_id` | uuid | The ticket it happened on. Joins to tickets.id. |
| `ticket_number` | integer | The public ticket number (#123). |
| `type` | text | What happened: created, status_changed, assigned, field_changed, custom_field_changed, resolved, reopened, sla_breached, merged_into, and so on. |
| `actor_type` | text | Who did it: user, ai, workflow, system, api_key, mcp or wallboard. |
| `actor_id` | text | The id of the user or workflow that did it, when there is one. |
| `field` | text | For field changes, the field that changed (a custom field's key for custom_field_changed). |
| `old_value` | jsonb | The value before the change, as JSON. Null when the value can be personal data (recipients, the AI summary, requester changes, fields marked Personal data). |
| `new_value` | jsonb | The value after the change, as JSON. Null when the value can be personal data (recipients, the AI summary, requester changes, fields marked Personal data). |
| `meta` | jsonb | Extra details as JSON, for example meta.target on SLA events. Only structural keys (ids, numbers, states, targets, token counts); keys that can hold free text, an address or a name are dropped. |
| `created_at` | timestamptz | When it happened (UTC). |
| `actor_name` | text | The agent's or admin's name when a person did it, the workflow's name when a workflow did it, otherwise null. |
| `created_date_local` | date | The date it happened, in the organisation's time zone (Settings, General). |
| `old_value_text` | text | old_value as plain text, easier to use in Power BI. Null when the value can be personal data (recipients, the AI summary, requester changes, fields marked Personal data). |
| `new_value_text` | text | new_value as plain text, easier to use in Power BI. Null when the value can be personal data (recipients, the AI summary, requester changes, fields marked Personal data). |

#### `reporting.sla_results`

Fact. Two rows per ticket: one for the first response target, one for the resolution target (current cycle). Whether each SLA target was met, missed, is still running or is paused. History across reopens is in ticket_events (sla_applied, sla_met, sla_breached ...).

Key: `ticket_id` + `target`.

| Column | Type | Meaning |
| --- | --- | --- |
| `ticket_id` | uuid | The ticket. Joins to tickets.id. |
| `ticket_number` | integer | The public ticket number (#123). |
| `sla_policy_id` | uuid | The SLA policy. Joins to sla_policies.id. |
| `target` | text | first_response or resolution. |
| `due_at` | timestamptz | When the target is due. Null when the ticket has no target. |
| `warn_at` | timestamptz | When the warning fires. |
| `achieved_at` | timestamptz | When the target was reached: the first response, or the latest resolve. |
| `breached` | boolean | True when the target was missed. |
| `state` | text | no_target, met, breached, paused or running. |
| `seconds_to_spare` | bigint | Seconds between the due time and the response (or now, if not reached yet). Negative when late. |

#### `reporting.ai_runs`

Fact. One row per AI step on a ticket. What the AI did, how long it took, the tokens it used and what it cost. Never the prompt, the output or errors.

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The run's id. |
| `ticket_id` | uuid | The ticket. Joins to tickets.id. |
| `step` | text | The step: triage, summarize, kb_search, reply, draft or related. |
| `provider` | text | openai or anthropic. |
| `model` | text | The model's name. |
| `input_tokens` | integer | Tokens sent to the model. |
| `output_tokens` | integer | Tokens the model returned. |
| `latency_ms` | integer | How long the step took, in milliseconds. |
| `status` | text | ok, error or skipped. |
| `created_at` | timestamptz | When the step ran (UTC). |
| `cost_usd` | numeric | Tokens times the model's price per million tokens, in US dollars. Null when the model has no price. |
| `created_date_local` | date | The date the step ran, in the organisation's time zone. |

#### `reporting.kb_citations`

Fact. One row per knowledge base article cited by an AI answer. Which articles the AI used. Join to tickets.ai_resolved to see which articles actually close tickets.

Key: `ai_run_id` + `article_id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `ai_run_id` | uuid | The AI reply step that cited the article. Joins to ai_runs.id. |
| `ticket_id` | uuid | The ticket. Joins to tickets.id. |
| `article_id` | uuid | The article. Joins to kb_articles.id. |
| `decision` | text | What the AI decided: answer or handoff. |
| `confidence` | numeric | The AI's confidence, from 0 to 1. |
| `created_at` | timestamptz | When the AI answered (UTC). |
| `created_date_local` | date | The date the AI answered, in the organisation's time zone. |

#### `reporting.ticket_links`

Fact. One row per link between two tickets. Read a row as "source type target", for example "#102 duplicate_of #100". Links are never deleted; removed_at is set instead.

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The link's id. |
| `source_id` | uuid | The ticket the link starts from. |
| `source_number` | integer | Its number. |
| `target_id` | uuid | The ticket the link points to. |
| `target_number` | integer | Its number. |
| `type` | text | parent_of, merged_into, split_from, cloned_from, duplicate_of or related. |
| `created_by_type` | text | Who made the link (the same values as actor_type). |
| `created_at` | timestamptz | When the link was made (UTC). |
| `removed_at` | timestamptz | When the link was removed, or null. |

#### `reporting.ticket_merges`

Fact. One row per merge. Duplicates combined into another ticket. The addresses a merge added to the reply list are left out on purpose.

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The merge's id. |
| `primary_id` | uuid | The ticket that was kept. |
| `secondary_id` | uuid | The ticket merged into it. |
| `actor_type` | text | Who merged them. |
| `from_ai_suggestion` | boolean | True when the merge came from an approved AI suggestion. |
| `moved_message_count` | integer | How many messages moved to the kept ticket. |
| `created_at` | timestamptz | When the merge happened (UTC). |
| `unmerged_at` | timestamptz | When the merge was undone, or null. |

#### `reporting.ticket_custom`

Dimension. One row per ticket. One typed column per custom field, named cf_<key> (plus cf_<key>_label for dropdowns and cf_<key>_name for agent fields). New fields add columns at the end. A field marked Personal data keeps its column here but is always null.

Key: `ticket_id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `ticket_id` | uuid | The ticket. Joins to tickets.id (one to one). |
| `ticket_number` | integer | The public ticket number (#123). |
| `cf_<key>` ... | depends on the field | One or two columns per custom field, see "Custom fields" above |

#### `reporting.custom_fields_flat`

Bridge. One row per ticket per custom field value (a multi-select gives one row per chosen value). The same custom field values as ticket_custom, as rows instead of columns. Best for slicing by a multi-select field. Fields marked Personal data are left out.

Key: `ticket_id` + `field_key` + `value_text`.

| Column | Type | Meaning |
| --- | --- | --- |
| `ticket_id` | uuid | The ticket. Joins to tickets.id. |
| `ticket_number` | integer | The public ticket number (#123). |
| `field_key` | text | The custom field's key (never changes). |
| `field_label` | text | The custom field's current label. |
| `field_type` | text | text, paragraph, number, decimal, checkbox, date, dropdown, multiselect, url or agent. |
| `value_text` | text | The stored value as text. A multi-select gives one row per chosen value. |
| `value_label` | text | The option's label for dropdowns and multi-selects, otherwise the same as value_text. |

#### `reporting.agents`

Dimension. One row per agent or admin. The people who work tickets. No email addresses.

Key: `user_id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `user_id` | uuid | The user's id. Joins to tickets.assignee_id. |
| `name` | text | Their name. |
| `role` | text | agent or admin. |
| `created_at` | timestamptz | When they were added (UTC). |

#### `reporting.teams`

Dimension. One row per department. Departments (called teams in the database), with their parent department.

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The department's id. Joins to tickets.team_id. |
| `name` | text | Its name. |
| `parent_id` | uuid | The department above it, or null at the top. |
| `parent_name` | text | The parent department's name. |
| `is_default` | boolean | True for the department new tickets go to by default. |
| `archived_at` | timestamptz | When it was archived, or null. |
| `position` | integer | Its order in lists. |

#### `reporting.team_members`

Bridge. One row per person per department. Who belongs to which department.

Key: `team_id` + `user_id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `team_id` | uuid | The department. Joins to teams.id. |
| `user_id` | uuid | The agent. Joins to agents.user_id. |
| `role` | text | member or lead. |

#### `reporting.sla_policies`

Dimension. One row per SLA policy. SLA policies with their business calendar.

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The policy's id. Joins to tickets.sla_policy_id. |
| `name` | text | Its name. |
| `enabled` | boolean | True when it's on. |
| `is_default` | boolean | True for the default policy. |
| `position` | integer | Its order: the first policy that matches a ticket wins. |
| `calendar_id` | uuid | The business calendar its clock follows. |
| `calendar_name` | text | The calendar's name. |
| `calendar_timezone` | text | The calendar's time zone. |
| `targets` | jsonb | The targets per priority, as JSON. |

#### `reporting.kb_articles`

Dimension. One row per knowledge base article. Article titles and sizes. Not the article text.

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The article's id. Joins to kb_citations.article_id. |
| `title` | text | Its title. |
| `published` | boolean | True when it's published (the AI only uses published articles). |
| `author_id` | uuid | Who wrote it. Joins to agents.user_id. |
| `created_at` | timestamptz | When it was written (UTC). |
| `updated_at` | timestamptz | When it last changed (UTC). |
| `word_count` | integer | How many words it has. |

#### `reporting.custom_field_definitions`

Dimension. One row per ticket custom field. Every ticket custom field, including archived ones, and the column it has in ticket_custom.

Key: `key`.

| Column | Type | Meaning |
| --- | --- | --- |
| `key` | text | The field's key (never changes). |
| `label` | text | Its current label. |
| `type` | text | text, paragraph, number, decimal, checkbox, date, dropdown, multiselect, url or agent. |
| `column_name` | text | Its column in ticket_custom (cf_<key>). |
| `depends_on` | text | For a dependent dropdown, the key of the field it depends on. |
| `position` | integer | Its order on the ticket. |
| `archived` | boolean | True when archived. Archived fields keep their column. |
| `visible_to_requester` | boolean | True when requesters can see it. |
| `ai_fillable` | boolean | True when the AI may fill it in. |
| `sensitive` | boolean | True when marked Personal data: its values are only in reporting_pii. |

#### `reporting.custom_field_options`

Dimension. One row per option of a dropdown or multi-select field. Option values and their labels, in order.

Key: `field_key` + `value`.

| Column | Type | Meaning |
| --- | --- | --- |
| `field_key` | text | The field's key. |
| `value` | text | The stored value (never changes). |
| `label` | text | The label people see. |
| `parent` | text | For a dependent dropdown, the parent option's value this option belongs to. |
| `sort` | integer | Its order in the list, from 1. |

#### `reporting.ai_model_prices`

Dimension. One row per AI model with a price. The price per million tokens used for ai_runs.cost_usd (Settings, AI).

Key: `model`.

| Column | Type | Meaning |
| --- | --- | --- |
| `model` | text | The model's name. Joins to ai_runs.model. |
| `input_per_million` | numeric | US dollars per million input tokens. |
| `output_per_million` | numeric | US dollars per million output tokens. |
| `updated_at` | timestamptz | When the price last changed (UTC). |

#### `reporting.dates`

Dimension. One row per day, from the first ticket's date to a year after today. A date table. Mark it as the date table in Power BI and join it to tickets.created_date_local.

Key: `date`.

| Column | Type | Meaning |
| --- | --- | --- |
| `date` | date | The day. |
| `year` | integer | The year. |
| `quarter` | integer | The quarter, 1 to 4. |
| `month` | integer | The month, 1 to 12. |
| `month_name` | text | The month's name (January ...). |
| `iso_year` | integer | The ISO week-numbering year. |
| `iso_week` | integer | The ISO week number. |
| `day_of_week` | integer | 1 (Monday) to 7 (Sunday). |
| `day_name` | text | The day's name (Monday ...). |
| `is_weekend` | boolean | True on Saturday and Sunday. |

#### `reporting.install`

Dimension. One row about this Unseat install. Which install the data comes from. MSPs add install_id as a column when they combine several clients in one model.

Key: `install_id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `install_id` | uuid | A random id created once per install. Use it as the client key. |
| `org_name` | text | The organisation's name (Settings, General). |
| `timezone` | text | The organisation's time zone. Every *_date_local column uses it. UTC if not set. |
| `unseat_version` | text | The Unseat version, when recorded. |
| `generated_at` | timestamptz | The time the row was read (now). |

### Personal data views (`reporting_pii`, only after an admin shares personal data)

#### `reporting_pii.tickets`

Dimension. One row per ticket. The personal data that left reporting.tickets: the AI summary, the requester's name and address, and the subject of confidential tickets.

Key: `ticket_id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `ticket_id` | uuid | The ticket. Joins to reporting.tickets.id (one to one). |
| `summary` | text | The AI's summary of the ticket (written from the email text). |
| `requester_name` | text | The requester's name. |
| `requester_email` | text | The requester's email address. |
| `subject` | text | The subject line, including confidential tickets' subjects, which reporting.tickets leaves empty. |

#### `reporting_pii.requesters`

Dimension. One row per user (requesters, agents and admins). Names and email addresses of everyone.

Key: `user_id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `user_id` | uuid | The user's id. Joins to reporting.tickets.requester_id. |
| `name` | text | Their name. |
| `email` | text | Their email address. |
| `role` | text | requester, agent or admin. |
| `created_at` | timestamptz | When they were added (UTC). |

#### `reporting_pii.messages`

Fact. One row per message on a ticket. Message text, without HTML, headers or addresses. Can be large: filter by date in Power Query before loading it into an Import model.

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The message's id. |
| `ticket_id` | uuid | The ticket. Joins to reporting.tickets.id. |
| `direction` | text | in (to the helpdesk) or out (to the requester). |
| `visibility` | text | public or internal (an internal note). |
| `author_type` | text | requester, agent, ai or system. |
| `author_id` | uuid | The user who wrote it, when there is one. |
| `channel` | text | email, teams or slack. |
| `body_text` | text | The message as plain text. |
| `created_at` | timestamptz | When it was written (UTC). |

#### `reporting_pii.ticket_events`

Fact. One row per change to a ticket. The full history, including the values reporting.ticket_events hides.

Key: `id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | The event's id. |
| `ticket_id` | uuid | The ticket it happened on. Joins to tickets.id. |
| `ticket_number` | integer | The public ticket number (#123). |
| `type` | text | What happened: created, status_changed, assigned, field_changed, custom_field_changed, resolved, reopened, sla_breached, merged_into, and so on. |
| `actor_type` | text | Who did it: user, ai, workflow, system, api_key, mcp or wallboard. |
| `actor_id` | text | The id of the user or workflow that did it, when there is one. |
| `field` | text | For field changes, the field that changed (a custom field's key for custom_field_changed). |
| `old_value` | jsonb | The value before the change, as JSON. |
| `new_value` | jsonb | The value after the change, as JSON. |
| `meta` | jsonb | Extra details as JSON, for example meta.target on SLA events. Every key, including addresses and names. |
| `created_at` | timestamptz | When it happened (UTC). |
| `actor_name` | text | The person's name when a user did it (requesters too), the workflow's name when a workflow did it, otherwise null. |
| `created_date_local` | date | The date it happened, in the organisation's time zone (Settings, General). |
| `old_value_text` | text | old_value as plain text, easier to use in Power BI. |
| `new_value_text` | text | new_value as plain text, easier to use in Power BI. |

#### `reporting_pii.ticket_custom`

Dimension. One row per ticket. The same columns as reporting.ticket_custom, with real values for fields marked Personal data.

Key: `ticket_id`.

| Column | Type | Meaning |
| --- | --- | --- |
| `ticket_id` | uuid | The ticket. Joins to tickets.id (one to one). |
| `ticket_number` | integer | The public ticket number (#123). |
| `cf_<key>` ... | depends on the field | One or two columns per custom field, see "Custom fields" above |

#### `reporting_pii.custom_fields_flat`

Bridge. One row per ticket per value of a field marked Personal data. The rows reporting.custom_fields_flat leaves out.

Key: `ticket_id` + `field_key` + `value_text`.

| Column | Type | Meaning |
| --- | --- | --- |
| `ticket_id` | uuid | The ticket. Joins to tickets.id. |
| `ticket_number` | integer | The public ticket number (#123). |
| `field_key` | text | The custom field's key (never changes). |
| `field_label` | text | The custom field's current label. |
| `field_type` | text | text, paragraph, number, decimal, checkbox, date, dropdown, multiselect, url or agent. |
| `value_text` | text | The stored value as text. A multi-select gives one row per chosen value. |
| `value_label` | text | The option's label for dropdowns and multi-selects, otherwise the same as value_text. |

<!-- column-reference:end -->
