# Reporting views: Unseat data in Power BI, Metabase or Excel

The Reports page (`/reports`) covers the everyday questions. When you want
your own dashboards, connect a BI tool straight to the database through the
read-only `reporting` schema.

- **Three views**, with no message bodies, passwords or API keys:
  - `reporting.tickets`: one row per ticket, with its times and SLA columns.
  - `reporting.ticket_events`: the full history of every ticket.
  - `reporting.custom_fields_flat`: one row per ticket per custom field value.
- **A separate read-only user** reads them. It can't see anything in `public`
  (users, settings, messages) and can't change anything.
- The migrations create the views, so they're always there and up to date.
  You never edit them; upgrading Unseat updates them.

## 1. Create the read-only user

Run this once as the database owner (the user in `DATABASE_URL`). Choose
your own password, and replace `unseat` with your database name if yours is
different.

```sql
create role unseat_reporting login password 'choose-a-long-password';
grant connect on database unseat to unseat_reporting;
grant usage on schema reporting to unseat_reporting;
grant select on all tables in schema reporting to unseat_reporting;
-- So views added by future upgrades can be read too:
alter default privileges in schema reporting grant select on tables to unseat_reporting;
```

To check that it worked, sign in as `unseat_reporting` and run:

```sql
select count(*) from reporting.tickets;   -- works
select email from public.users;           -- ERROR: permission denied
```

After an upgrade that adds views (v1.3 adds `reporting.ticket_links` and
`reporting.ticket_merges`), the `alter default privileges` line covers them
only if the upgrade's migrations ran as the same database user that ran it.
If a new view says "permission denied", run the grant again as the owner:

```sql
grant select on all tables in schema reporting to unseat_reporting;
```

To remove access later:

```sql
revoke all on all tables in schema reporting from unseat_reporting;
revoke usage on schema reporting from unseat_reporting;
revoke connect on database unseat from unseat_reporting;
drop role unseat_reporting;
```

### Where to run it

- **Vercel + Neon:** in the Neon console, open the SQL Editor on your
  database and paste the SQL. Then use the connection string Neon shows for
  the new role (host, database, `sslmode=require`). You can also create the
  role on Neon's Roles page, but you still need to run the `grant` lines.
- **Docker (`docker compose up`):** run `docker compose exec db psql -U unseat unseat`,
  then paste. To reach the database from a BI tool on another computer,
  publish port 5432 in `docker-compose.yml` and keep it behind your firewall
  or VPN.
- **Azure Database for PostgreSQL:** connect with `psql` or Azure Data Studio
  as the admin user and paste. Add your BI tool's address to the server's
  firewall rules, and keep `sslmode=require`.

## 2. Connect your tool

You'll need these connection details: the host, port `5432`, database
`unseat`, user `unseat_reporting` and your password. SSL is required,
except for a local Docker database.

- **Power BI Desktop:** choose Get data, then PostgreSQL database. Enter the
  server and database, and choose *Import* (or *DirectQuery* for live
  numbers). Pick *Database* credentials, sign in as the reporting user and
  select the `reporting` views.
- **Metabase:** go to Admin, Databases, Add database, PostgreSQL. Fill in
  the details, then under *Schemas* choose *Only these* and enter
  `reporting`.
- **Excel (Windows):** choose Data, Get Data, From Database, From PostgreSQL
  Database. Recent Excel versions include the driver; older ones need the
  Npgsql driver. For a one-off, the *Export CSV* buttons on `/reports` are
  quicker.

## 3. What's in the views

All times are `timestamptz` in UTC. Durations are in seconds.

### `reporting.tickets`

| Column | Meaning |
| --- | --- |
| `id`, `number` | The internal id, and the public ticket number (#123) |
| `subject`, `status`, `priority`, `category`, `tags`, `channel` | Built-in fields |
| `requester_id`, `requester_name`, `requester_email` | Who asked |
| `assignee_id`, `assignee_name` | Who is working on it (null means unassigned) |
| `ai_state`, `resolved_by`, `summary` | The AI's progress on the ticket; `resolved_by` is `agent`, `ai` or null |
| `created_at`, `updated_at`, `first_response_at`, `resolved_at` | Key times |
| `first_response_seconds`, `resolution_seconds` | Time from creation to the first response, and to resolution |
| `sla_policy_id`, `first_response_due_at`, `resolution_due_at`, `first_response_warn_at`, `resolution_warn_at` | SLA targets for the current cycle |
| `first_response_breached`, `resolution_breached`, `sla_paused_seconds` | SLA state |
| `custom` | Every custom field as JSON. `custom_fields_flat` is easier to use |
| `merged_into_id`, `merged_into_number`, `merged_at` | For a ticket merged into another one: that ticket, and when it was merged. Null otherwise |
| `is_merged` | `true` when the ticket was merged into another one (a duplicate) |
| `created_via` | How the ticket came to exist: `email`, `agent`, `api`, `split`, `clone`, `runbook`, `intake_form` |

New columns are always added at the end, and nothing is renamed or removed,
so a report built on these views keeps working after an upgrade.

### `reporting.ticket_links`

Typed links between two tickets: `id`, `source_id`, `source_number`,
`target_id`, `target_number`, `type` (`parent_of`, `merged_into`,
`split_from`, `cloned_from`, `duplicate_of`, `related`), `created_by_type`,
`created_at` and `removed_at` (set when the link was removed; links are
never deleted). Read a row as "source *type* target", for example "#102
duplicate_of #100". No names or addresses.

### `reporting.ticket_merges`

One row per merge: `id`, `primary_id` (the ticket kept), `secondary_id` (the
ticket merged into it), `actor_type`, `from_ai_suggestion` (the merge came
from an approved AI suggestion), `moved_message_count`, `created_at` and
`unmerged_at` (set when the merge was undone). The addresses a merge added
to the reply list are left out on purpose.

### `reporting.ticket_events`

Every change ever made to a ticket. Sort by `created_at` to read them in
order. The columns are:

- `type`: what happened (`created`, `status_changed`, `assigned`, `resolved`,
  `reopened`, `sla_breached`, ...).
- `actor_type`: who did it (`user`, `ai`, `workflow`, `system`, ...).
- `field`, `old_value`, `new_value`: what changed.
- `meta`: extra details as JSON. SLA breaches carry `meta.target`
  (`first_response` or `resolution`) and `meta.dueAt`.

### `reporting.custom_fields_flat`

The columns are `ticket_id`, `ticket_number`, `field_key`, `field_label`,
`field_type`, `value_text` (the stored value) and `value_label` (the
option's label, for dropdowns). A multi-select field gives one row per
chosen value. To slice anything by a custom field, join this view to
`reporting.tickets` on `ticket_id`.

## 4. The same numbers as the Reports page

These follow the definitions in `lib/reports/metrics.ts`. "In range" means
`from <= time < to`. On the Reports page, days (for "Last 30 days" and for
each point on a chart) start at midnight in the organisation's time zone,
set in Settings › General.

### Merged tickets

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

```sql
-- Tickets created per day, with days starting at midnight in your time zone
-- (the Reports page uses the time zone set in Settings › General).
-- Merged tickets are duplicates, so they're left out, like on the Reports page.
select date_trunc('day', e.created_at at time zone 'Europe/London') as day, count(*)
from reporting.ticket_events e join reporting.tickets t on t.id = e.ticket_id
where e.type = 'created' and not t.is_merged
group by 1 order by 1;

-- Tickets merged per day (merges that were undone later don't count)
select date_trunc('day', e.created_at at time zone 'Europe/London') as day, count(*)
from reporting.ticket_events e
where e.type = 'merged_into'
  and not exists (select 1 from reporting.ticket_events u
                  where u.ticket_id = e.ticket_id and u.type = 'unmerged' and u.created_at > e.created_at)
group by 1 order by 1;

-- Median and p90 first response, in hours
select percentile_cont(0.5) within group (order by first_response_seconds) / 3600 as median_h,
       percentile_cont(0.9) within group (order by first_response_seconds) / 3600 as p90_h
from reporting.tickets where first_response_at >= now() - interval '30 days' and not is_merged;

-- Resolved by the AI. Message rows aren't in the views, so this is an upper
-- bound: the Reports page also leaves out tickets where an agent replied publicly.
select avg((resolved_by = 'ai')::int) as ai_resolved_rate
from reporting.tickets
where status in ('resolved', 'closed') and resolved_at >= now() - interval '30 days' and not is_merged;

-- First response SLA compliance
select avg((first_response_at is not null and first_response_at <= first_response_due_at)::int) as on_time
from reporting.tickets
where first_response_due_at is not null and not is_merged
  and (first_response_at is not null or first_response_due_at <= now())
  and least(coalesce(first_response_at, first_response_due_at), first_response_due_at) >= now() - interval '30 days';

-- Tickets by a custom field
select value_label, count(*)
from reporting.custom_fields_flat
where field_key = 'device_type' group by 1 order by 2 desc;
```

The full definitions:

Every ticket number below leaves out merged tickets (see "Merged tickets"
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
  `resolved_by = 'ai'` and no public reply written by an agent.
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
  sides of the share.
- **AI cost:** tokens per model, times the price per million tokens set in
  Settings > AI. Models without a price are listed but left out of the
  total. AI runs on tickets that were later merged count: the money was spent.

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

The reporting views don't include the runbook tables or the runbook columns
yet (`created_via` and `is_merged` are on `reporting.tickets`), so the
runbook numbers are on the Reports page, in saved reports and in their CSV
exports (the Runbooks section has its own "Export CSV").
