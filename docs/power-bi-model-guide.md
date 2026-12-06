# Building the Unseat Power BI model by hand

This guide builds the same model as the starter project in
[`integrations/powerbi/unseat-starter/`](../integrations/powerbi/README.md),
step by step. Use it if you want your own model, can't open Power BI
projects, or want to know how the starter works. Follow it to the end and
your numbers match the Reports page (`/reports`).

A test checks that every table, relationship and measure named here is in
the starter, so the two can't drift apart.

## 1. Connect

[Power BI and Unseat](power-bi.md) covers getting connection details from
Settings › Reporting and connecting from each kind of install (Vercel with
Neon, Docker, Azure). In short: Get data, PostgreSQL database, the host and
database from Settings › Reporting, *Import*, then *Database* credentials
with the reporting login (`unseat_reporting_<database>`).

A web feed (OData) that needs no database connection is coming with the
v1.5 API.

## 2. Load these views

In the Navigator, tick these views from the `reporting` schema. Every column
is described in the [column reference](reporting-views.md#column-reference).

| View | Role in the model | Why |
| --- | --- | --- |
| `tickets` | Fact | One row per ticket. Most measures live here |
| `ticket_events` | Fact | Ticket history: created, resolved, reopened, SLA breaches |
| `sla_results` | Fact | Two rows per ticket, one per SLA target |
| `ai_runs` | Fact | AI steps, tokens and cost |
| `kb_citations` | Fact | Knowledge base articles the AI cited |
| `dates` | Dimension | The date table |
| `agents` | Dimension | Agents and admins |
| `teams` | Dimension | Departments |
| `sla_policies` | Dimension | SLA policies |
| `kb_articles` | Dimension | Article titles |
| `custom_field_options` | Dimension | Dropdown and multi-select option labels, in order |
| `install` | Dimension | One row about the install (time zone, install id) |
| `ticket_custom` | Dimension | One typed column per custom field |
| `custom_fields_flat` | Bridge | One row per custom field value, for multi-select slicing |

You can skip `ticket_links`, `ticket_merges`, `team_members`,
`custom_field_definitions` and `ai_model_prices` unless you need them. Leave
the `reporting_pii` views out unless an admin has shared personal data and
you need names, addresses or message text; join them on `ticket_id` or
`user_id`. `reporting_pii.messages` holds full message text and grows the
file fast, so filter it by date in Power Query.

## 3. Power Query steps

Open *Transform data* and check these before you load:

1. **`tickets`: remove the `tags` column.** It's a Postgres array, which
   Power BI doesn't load. `tags_text` has the same tags as text, separated
   by `; `.
2. **Column types.** The connector usually gets them right. If it doesn't:
   `numeric` columns (`cost_usd`, `confidence`, prices) are *Decimal
   Number*, the `*_date_local` columns and `dates[date]` are *Date*, and
   `*_at` columns are *Date/Time*. All `*_at` times are UTC.
3. **Use the text twins.** Use `tags_text` instead of `tags`, and
   `old_value_text` / `new_value_text` instead of the JSON columns in
   `ticket_events`.
4. **Don't pick columns in `ticket_custom`.** No *Choose columns* or
   *Remove other columns* step on it. That way a new custom field shows up
   as a new column the next time you refresh in Desktop. (After adding a
   field, refresh in Desktop and publish again; the Power BI service doesn't
   add columns on its own.)
5. **Parameters.** Make two text parameters, `Server` (for example
   `ep-cool-name-123456.eu-central-1.aws.neon.tech:5432`) and `Database`
   (`unseat`), and use them in each query's source step:
   `PostgreSQL.Database(Server, Database)`. Then one change points the
   whole model at another install.

## 4. Star schema

```mermaid
erDiagram
    dates ||--o{ tickets : "created_date_local (active)"
    dates ||--o{ tickets : "resolved_date_local (inactive)"
    agents ||--o{ tickets : "assignee_id"
    teams ||--o{ tickets : "team_id"
    sla_policies ||--o{ tickets : "sla_policy_id"
    tickets ||--|| ticket_custom : "ticket_id (one to one)"
    tickets ||--o{ ticket_events : "ticket_id"
    tickets ||--o{ sla_results : "ticket_id"
    tickets ||--o{ ai_runs : "ticket_id"
    tickets ||--o{ kb_citations : "ticket_id"
    tickets ||--o{ custom_fields_flat : "ticket_id"
    kb_articles ||--o{ kb_citations : "article_id"
```

Create these relationships in Model view. "From" is the many side.

<!-- relationships:start -->
| From (many) | To (one) | Cardinality | Cross filter | Active |
| --- | --- | --- | --- | --- |
| `tickets[created_date_local]` | `dates[date]` | Many to one | Single | Yes |
| `tickets[resolved_date_local]` | `dates[date]` | Many to one | Single | No |
| `tickets[assignee_id]` | `agents[user_id]` | Many to one | Single | Yes |
| `tickets[team_id]` | `teams[id]` | Many to one | Single | Yes |
| `tickets[sla_policy_id]` | `sla_policies[id]` | Many to one | Single | Yes |
| `ticket_events[ticket_id]` | `tickets[id]` | Many to one | Single | Yes |
| `sla_results[ticket_id]` | `tickets[id]` | Many to one | Single | Yes |
| `ai_runs[ticket_id]` | `tickets[id]` | Many to one | Single | Yes |
| `kb_citations[ticket_id]` | `tickets[id]` | Many to one | Single | Yes |
| `kb_citations[article_id]` | `kb_articles[id]` | Many to one | Single | Yes |
| `custom_fields_flat[ticket_id]` | `tickets[id]` | Many to one | Single | Yes |
| `ticket_custom[ticket_id]` | `tickets[id]` | One to one | Both | Yes |
<!-- relationships:end -->

`custom_field_options` and `install` stay unconnected: they're lookups.

**Mark `dates` as the date table** (Table tools, Mark as date table, column
`date`), and turn off *Auto date/time* under File › Options › Current file ›
Data load, so Power BI doesn't build hidden date tables.

**Why the local date columns.** `dates` joins on `created_date_local`, not
on `created_at`. The `*_date_local` columns are already in your
organisation's time zone (Settings › General), the same days the Reports
page uses. `created_at` is UTC, so a ticket created at 11 pm in New York
would land on the next day.

**Resolved date.** The relationship to `resolved_date_local` is inactive,
because a table can only have one active path. To chart something by
resolved date in your own measure, switch to it:

```dax
Resolved by resolved date =
    CALCULATE ( COUNTROWS ( tickets ), USERELATIONSHIP ( tickets[resolved_date_local], dates[date] ) )
```

The starter's measures don't need it: each one reads the date range from
`dates` and applies it to its own date column (see "Measures").

## 5. Custom fields

There are two ways to see custom fields, and both are in the model.

**`ticket_custom`: one column per field.** Each field gets a typed column
named `cf_<key>`: a number field is a whole number, a date field a date, a
checkbox true or false. Dropdowns get two columns, `cf_<key>` (the stored
value) and `cf_<key>_label` (the label people see); agent fields get
`cf_<key>` (the id) and `cf_<key>_name`. Multi-select fields are one text
column with the chosen labels joined by `; `. It's joined one to one with
`tickets`, so you can drag any `cf_` column onto any visual.

*Worked example, a dropdown.* Acme Robotics has a dropdown field "Device
type" with key `device_type`. To see tickets created per device type, put
`ticket_custom[cf_device_type_label]` on the axis of a bar chart and
`[Tickets created]` in Values. Use `cf_device_type` (the stored value) in
measures or filters that must survive a label being renamed.

**`custom_fields_flat`: one row per value.** This is the right shape for
multi-select fields, where one ticket has several values. It's joined to
`tickets` on `ticket_id`.

*Worked example, a multi-select.* Acme Robotics has a multi-select
"Affected systems" with key `affected_systems`. A ticket can pick "VPN" and
"Email". To count tickets per system:

1. Add a table visual with `custom_fields_flat[value_label]`.
2. Add a filter on the visual: `custom_fields_flat[field_key]` is
   `affected_systems`.
3. Add this measure, which counts each ticket once per value:

```dax
Tickets per value = DISTINCTCOUNT ( custom_fields_flat[ticket_id] )
```

A ticket with both values counts once under each, just like the Reports
page when you split by a multi-select field. The starter's Custom fields
page shows every field and value this way. To sort values in the order the
admin set, look up `custom_field_options[sort]` by `field_key` and `value`.

Fields marked **Personal data** are null in `reporting.ticket_custom` and
left out of `reporting.custom_fields_flat`. Their values are in the
`reporting_pii` versions once an admin shares personal data.

## 6. Measures

Add these measures to the `tickets` table (the starter keeps them all
there, in display folders). Each one follows the Reports page definition
from `lib/reports/metrics.ts`, quoted above it, so the numbers match
`/reports`.

Three rules hold for every measure:

- **The date range.** `MIN ( dates[date] )` and `MAX ( dates[date] )` give
  the range from whatever date slicer or axis is on the page.
  `REMOVEFILTERS ( dates )` then stops the active relationship from also
  filtering tickets by creation date, and the measure applies the range to
  the column its definition names (for example the first response date for
  response times). With no date filter, the range is everything.
- **Merged and runbook task tickets.** The Reports page leaves out tickets
  merged into another one (duplicates) and HR runbook task tickets
  (internal steps), so the measures filter `is_merged` and
  `is_runbook_task` the same way. SLA breaches and AI cost keep merged
  tickets, as the definitions say.
- **Medians, not only averages.** Times are the median and the 90th
  percentile, with `PERCENTILEX.INC`, which interpolates the same way as
  Postgres's `percentile_cont` behind the Reports page.

Two tiny differences are expected: `first_response_seconds` and
`resolution_seconds` are rounded to whole seconds, and `ai_runs.cost_usd`
is rounded to six decimals per AI step, so a median or a cost can differ in
the last decimal place.

<!-- measures:start (generated by integrations/powerbi/build-starter.mjs) -->

### Tickets created

Reports page definition (`tickets_created`): Count of tickets whose "created" event is in range, leaving out tickets merged into another one. Split and cloned tickets count.

```dax
Tickets created =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    RETURN
        CALCULATE (
            DISTINCTCOUNT ( ticket_events[ticket_id] ),
            REMOVEFILTERS ( dates ),
            ticket_events[type] = "created",
            ticket_events[created_date_local] >= _from,
            ticket_events[created_date_local] <= _to,
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
```

### Tickets resolved

Reports page definition (`tickets_resolved`): Tickets that are resolved or closed now and were last resolved in range.

```dax
Tickets resolved =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    RETURN
        CALCULATE (
            COUNTROWS ( tickets ),
            REMOVEFILTERS ( dates ),
            tickets[status] IN { "resolved", "closed" },
            tickets[resolved_date_local] >= _from,
            tickets[resolved_date_local] <= _to,
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
```

### Open tickets

Reports page definition (`tickets_open`): Tickets that are new, open or pending right now.

```dax
Open tickets =
    CALCULATE (
        COUNTROWS ( tickets ),
        REMOVEFILTERS ( dates ),
        tickets[is_open] = TRUE (),
        tickets[is_merged] = FALSE (),
        tickets[is_runbook_task] = FALSE ()
    )
```

### Median first response hours

Reports page definition (`first_response_time`): first_response_at minus created_at, for tickets whose first response is in range. The first response is the first public reply to the requester by an agent or the AI.

```dax
Median first response hours =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    VAR _responded =
        CALCULATETABLE (
            tickets,
            REMOVEFILTERS ( dates ),
            tickets[first_response_date_local] >= _from,
            tickets[first_response_date_local] <= _to,
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
    RETURN
        IF (
            ISEMPTY ( _responded ),
            BLANK (),
            PERCENTILEX.INC ( _responded, tickets[first_response_seconds], 0.5 ) / 3600
        )
```

### P90 first response hours

Reports page definition (`first_response_time`): first_response_at minus created_at, for tickets whose first response is in range. The first response is the first public reply to the requester by an agent or the AI.

```dax
P90 first response hours =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    VAR _responded =
        CALCULATETABLE (
            tickets,
            REMOVEFILTERS ( dates ),
            tickets[first_response_date_local] >= _from,
            tickets[first_response_date_local] <= _to,
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
    RETURN
        IF (
            ISEMPTY ( _responded ),
            BLANK (),
            PERCENTILEX.INC ( _responded, tickets[first_response_seconds], 0.9 ) / 3600
        )
```

### Median resolution hours

Reports page definition (`resolution_time`): resolved_at minus created_at, for tickets resolved in range. If a ticket was reopened, the latest resolve counts.

```dax
Median resolution hours =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    VAR _resolved =
        CALCULATETABLE (
            tickets,
            REMOVEFILTERS ( dates ),
            tickets[status] IN { "resolved", "closed" },
            tickets[resolved_date_local] >= _from,
            tickets[resolved_date_local] <= _to,
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
    RETURN
        IF (
            ISEMPTY ( _resolved ),
            BLANK (),
            PERCENTILEX.INC ( _resolved, tickets[resolution_seconds], 0.5 ) / 3600
        )
```

### P90 resolution hours

Reports page definition (`resolution_time`): resolved_at minus created_at, for tickets resolved in range. If a ticket was reopened, the latest resolve counts.

```dax
P90 resolution hours =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    VAR _resolved =
        CALCULATETABLE (
            tickets,
            REMOVEFILTERS ( dates ),
            tickets[status] IN { "resolved", "closed" },
            tickets[resolved_date_local] >= _from,
            tickets[resolved_date_local] <= _to,
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
    RETURN
        IF (
            ISEMPTY ( _resolved ),
            BLANK (),
            PERCENTILEX.INC ( _resolved, tickets[resolution_seconds], 0.9 ) / 3600
        )
```

### Resolved by AI

Reports page definition (`ai_resolved`): Tickets resolved in range with resolved_by = AI and no public reply from an agent (the top half of the AI-resolved rate).

```dax
Resolved by AI =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    RETURN
        CALCULATE (
            COUNTROWS ( tickets ),
            REMOVEFILTERS ( dates ),
            tickets[status] IN { "resolved", "closed" },
            tickets[ai_resolved] = TRUE (),
            tickets[resolved_date_local] >= _from,
            tickets[resolved_date_local] <= _to,
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
```

### Resolved by AI %

Reports page definition (`ai_resolved_rate`): Tickets resolved in range with resolved_by = AI and no public reply from an agent, divided by all tickets resolved in range.

```dax
Resolved by AI % =
    DIVIDE ( [Resolved by AI], [Tickets resolved] )
```

### AI cost

Reports page definition (`ai_cost`): Sum of tokens times the price per million tokens set for each model in Settings > AI, over AI runs in range (merged tickets included: the money was spent). Models without a price are listed but not added to the total.

```dax
AI cost =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    RETURN
        CALCULATE (
            SUM ( ai_runs[cost_usd] ),
            REMOVEFILTERS ( dates ),
            ai_runs[created_date_local] >= _from,
            ai_runs[created_date_local] <= _to,
            tickets[is_runbook_task] = FALSE ()
        )
```

### Reopen rate

Reports page definition (`reopen_rate`): Tickets with a "resolved" event in range that were reopened afterwards, divided by all tickets with a "resolved" event in range.

```dax
Reopen rate =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    -- Each ticket's first "resolved" event in range.
    VAR _resolved =
        CALCULATETABLE (
            ADDCOLUMNS (
                VALUES ( ticket_events[ticket_id] ),
                "@first_resolved", CALCULATE ( MIN ( ticket_events[created_at] ) )
            ),
            REMOVEFILTERS ( dates ),
            ticket_events[type] = "resolved",
            ticket_events[created_date_local] >= _from,
            ticket_events[created_date_local] <= _to,
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
    -- Of those, the ones with a "reopened" event afterwards.
    VAR _reopened =
        FILTER (
            _resolved,
            VAR _id = ticket_events[ticket_id]
            VAR _at = [@first_resolved]
            RETURN
                NOT ISEMPTY (
                    CALCULATETABLE (
                        ticket_events,
                        REMOVEFILTERS ( dates ),
                        REMOVEFILTERS ( ticket_events ),
                        ticket_events[ticket_id] = _id,
                        ticket_events[type] = "reopened",
                        ticket_events[created_at] > _at
                    )
                )
        )
    RETURN
        DIVIDE ( COUNTROWS ( _reopened ), COUNTROWS ( _resolved ) )
```

### SLA breaches

Reports page definition (`sla_breaches`): Count of "sla_breached" events in range (first response and resolution, every cycle), including breaches on a ticket before it was merged into another one.

```dax
SLA breaches =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    RETURN
        CALCULATE (
            COUNTROWS ( ticket_events ),
            REMOVEFILTERS ( dates ),
            ticket_events[type] = "sla_breached",
            ticket_events[created_date_local] >= _from,
            ticket_events[created_date_local] <= _to,
            tickets[is_runbook_task] = FALSE ()
        )
```

### First response SLA %

Reports page definition (`sla_first_response_compliance`): Tickets with a first response target whose first response came on or before first_response_due_at, divided by tickets with that target that have responded or whose due time has passed. Merged tickets are left out of both.

```dax
First response SLA % =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    -- Responded, or the due time has passed (seconds_to_spare <= 0). The range
    -- applies to the earlier of the response and the due time.
    VAR _eligible =
        CALCULATETABLE (
            FILTER (
                ADDCOLUMNS (
                    sla_results,
                    "@range_date",
                        VAR _due = RELATED ( tickets[first_response_due_date_local] )
                        RETURN
                            IF (
                                ISBLANK ( sla_results[achieved_at] ),
                                _due,
                                MIN ( RELATED ( tickets[first_response_date_local] ), _due )
                            )
                ),
                NOT ISBLANK ( sla_results[due_at] )
                    && ( NOT ISBLANK ( sla_results[achieved_at] ) || sla_results[seconds_to_spare] <= 0 )
                    && [@range_date] >= _from
                    && [@range_date] <= _to
            ),
            REMOVEFILTERS ( dates ),
            sla_results[target] = "first_response",
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
    VAR _met =
        FILTER (
            _eligible,
            NOT ISBLANK ( sla_results[achieved_at] ) && sla_results[achieved_at] <= sla_results[due_at]
        )
    RETURN
        DIVIDE ( COUNTROWS ( _met ), COUNTROWS ( _eligible ) )
```

### Resolution SLA %

Reports page definition (`sla_resolution_compliance`): Tickets with a resolution target resolved on or before resolution_due_at (current cycle), divided by tickets with that target that are resolved or whose due time has passed. Merged tickets are left out of both.

```dax
Resolution SLA % =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    -- Resolved (or closed), or the due time has passed. The range applies to
    -- the earlier of the resolve and the due time.
    VAR _eligible =
        CALCULATETABLE (
            FILTER (
                ADDCOLUMNS (
                    sla_results,
                    "@done",
                        RELATED ( tickets[status] ) IN { "resolved", "closed" }
                            && NOT ISBLANK ( sla_results[achieved_at] ),
                    "@range_date",
                        VAR _due = RELATED ( tickets[resolution_due_date_local] )
                        RETURN
                            IF (
                                RELATED ( tickets[status] ) IN { "resolved", "closed" }
                                    && NOT ISBLANK ( sla_results[achieved_at] ),
                                MIN ( RELATED ( tickets[resolved_date_local] ), _due ),
                                _due
                            )
                ),
                NOT ISBLANK ( sla_results[due_at] )
                    && ( [@done] || ( ISBLANK ( sla_results[achieved_at] ) && sla_results[seconds_to_spare] <= 0 ) )
                    && [@range_date] >= _from
                    && [@range_date] <= _to
            ),
            REMOVEFILTERS ( dates ),
            sla_results[target] = "resolution",
            tickets[is_merged] = FALSE (),
            tickets[is_runbook_task] = FALSE ()
        )
    VAR _met =
        FILTER ( _eligible, [@done] && sla_results[achieved_at] <= sla_results[due_at] )
    RETURN
        DIVIDE ( COUNTROWS ( _met ), COUNTROWS ( _eligible ) )
```

### KB citations

Not on the Reports page: an extra for the starter's AI and KB page.

```dax
KB citations =
    VAR _from = MIN ( dates[date] )
    VAR _to = MAX ( dates[date] )
    RETURN
        CALCULATE (
            COUNTROWS ( kb_citations ),
            REMOVEFILTERS ( dates ),
            kb_citations[created_date_local] >= _from,
            kb_citations[created_date_local] <= _to,
            tickets[is_runbook_task] = FALSE ()
        )
```

<!-- measures:end -->

## 7. Check your numbers

Pick the last 30 days on the Reports page, and the same 30 days on a date
slicer in Power BI (ending today). Compare:

- [ ] Tickets created
- [ ] Median first response hours
- [ ] First response SLA %

If they differ, look at these first:

1. **Time zone.** The `*_date_local` columns follow Settings › General. If
   you changed it after loading, refresh the model. `reporting.install`
   shows the time zone the views used.
2. **The date range.** The Reports page's "Last 30 days" ends now, today
   included. Make sure your slicer includes today.
3. **The dates relationship.** It must be on `created_date_local`, not
   `created_at`, and `dates` must be marked as the date table.
4. **Filters on the Reports page.** Department, assignee or "Include
   merged tickets" change its numbers; clear them, or set the same filters
   in Power BI.
5. **Stale data.** Import models show the data from the last refresh.

Department filters on the Reports page include sub-departments. Slicing by
`teams[name]` in Power BI doesn't; use `teams[parent_name]` to group
sub-departments under their parent.

## 8. Refresh

- **Import with scheduled refresh** is the right default. Publish to the
  Power BI service, then set the data source credentials (Database, the
  reporting login) and a refresh schedule in the semantic model's
  settings. Eight refreshes a day is plenty for a helpdesk.
- **DirectQuery** sends every visual to the database while people look at
  the report. On Neon that keeps the database awake (and billing). It's
  only worth it on a database that's always on, such as Azure Database for
  PostgreSQL, with a small model. The starter is an Import model.
- **Incremental refresh** comes with the OData feed in v1.5: it partitions
  the history tables by `created_at`, so each refresh only reads recent
  rows. With a direct database connection and a helpdesk-sized database, a
  full refresh is usually quick enough.

## 9. Many installs (MSPs)

If you run Unseat for several clients, one model per client is simplest.
To see every client in one model:

1. Create a table (Enter data) with one row per client: `Client`, `Server`,
   `Database`.
2. Turn each view's query into a function of server and database, for
   example `(Server as text, Database as text) => PostgreSQL.Database(Server, Database){[Schema = "reporting", Item = "tickets"]}[Data]`.
3. Add a column to the client table that calls the function, expand it,
   and do the same for each view. Give each client its own credentials in
   Data source settings: each install has its own reporting login
   (`unseat_reporting_<database>`), so one client's password never opens
   another client's database, even on a shared server.
4. Load `reporting.install` the same way and keep `install_id` on every
   appended table as the client key, so a slicer on the client filters
   everything. The relationships stay as they are: every id is a random
   UUID, so ids from different installs never collide. Ticket numbers do:
   they start at 1 in every install, so show `install_id` (or the client
   name) next to `number`. One exception is `dates`: load it from one
   install only, or remove duplicate dates after appending.

`requester_domain` on `tickets` groups tickets by the requester's email
domain, which is often the client's company within one install.
