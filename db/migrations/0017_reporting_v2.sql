CREATE TABLE "ai_model_prices" (
	"model" text PRIMARY KEY NOT NULL,
	"input_per_million" numeric NOT NULL,
	"output_per_million" numeric NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "field_definitions" ADD COLUMN "sensitive" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "messages_ticket_reply_idx" ON "messages" USING btree ("ticket_id","direction","visibility","author_type");--> statement-breakpoint

-- Reporting v2 (docs/reporting-views.md, docs/power-bi.md). Personal data
-- moves out of the default `reporting` schema into `reporting_pii`, which the
-- read-only reporting role can read only when an admin shares personal data.
-- Views still run with their owner's rights (D103). From here on the views
-- only grow: new columns go at the end, nothing is renamed or removed.

-- Long-text fields are personal data by default (they hold free text from people).
update field_definitions set sensitive = true where type = 'paragraph';--> statement-breakpoint

-- One id per install, so an MSP can tell clients apart after appending many.
insert into settings (key, value) values ('install', jsonb_build_object('id', gen_random_uuid()))
on conflict (key) do nothing;--> statement-breakpoint

create schema if not exists reporting_pii;--> statement-breakpoint

-- One row about this install. Other views read it as
-- `(select timezone from reporting.install offset 0)`: the offset keeps
-- Postgres from inlining it, so the time zone lookup runs once per query
-- instead of once per row.
-- `timezone` is the org time zone (Settings,
-- General), checked against the server's list so a bad value falls back to
-- UTC instead of breaking every view that uses it.
create or replace view reporting.install as
select (si.value->>'id')::uuid as install_id,
       nullif(so.value->>'name', '') as org_name,
       coalesce((select z.name from pg_timezone_names z where z.name = so.value->>'timezone' limit 1), 'UTC') as timezone,
       si.value->>'version' as unseat_version,
       now() as generated_at
from (select 1) one
left join public.settings si on si.key = 'install'
left join public.settings so on so.key = 'org';--> statement-breakpoint

-- One-time break (decided for v1.4): requester name and email, the AI summary
-- and the raw custom jsonb leave this view. They're in reporting_pii.tickets;
-- typed custom field columns are in reporting.ticket_custom.
drop view if exists reporting.tickets;--> statement-breakpoint
create view reporting.tickets as
select t.id, t.number,
       -- A confidential ticket (an HR exit) usually names the person in its subject.
       case when t.confidential then null else t.subject end as subject,
       t.status, t.priority, t.category, t.channel,
       t.tags, array_to_string(t.tags, '; ') as tags_text,
       t.requester_id, nullif(lower(split_part(rq.email, '@', 2)), '') as requester_domain,
       t.assignee_id, asg.name as assignee_name,
       t.team_id, tm.name as team_name,
       t.ai_state, t.resolved_by,
       t.created_at, t.updated_at, t.first_response_at, t.resolved_at,
       (t.created_at at time zone org.timezone)::date as created_date_local,
       (t.resolved_at at time zone org.timezone)::date as resolved_date_local,
       extract(epoch from t.first_response_at - t.created_at)::bigint as first_response_seconds,
       extract(epoch from t.resolved_at - t.created_at)::bigint as resolution_seconds,
       (t.status in ('new', 'open', 'pending')) as is_open,
       t.sla_policy_id, t.first_response_due_at, t.resolution_due_at,
       t.first_response_warn_at, t.resolution_warn_at,
       t.first_response_breached, t.resolution_breached, t.sla_paused_seconds,
       t.sla_paused_at,
       ev.reopen_count,
       rp.agent_public_replies, rp.ai_public_replies,
       (t.resolved_by = 'ai' and rp.agent_public_replies = 0) as ai_resolved,
       t.merged_into_id, mi.number as merged_into_number, t.merged_at,
       (t.merged_into_id is not null) as is_merged,
       t.created_via,
       -- HR runbook task tickets: the Reports page leaves them out by default.
       (t.runbook_id is not null and t.task_key is not null) as is_runbook_task,
       t.runbook_id, t.due_at, t.confidential,
       -- Power BI has no IANA time zones, so range filters need local dates from SQL.
       (t.first_response_at at time zone org.timezone)::date as first_response_date_local,
       (t.first_response_due_at at time zone org.timezone)::date as first_response_due_date_local,
       (t.resolution_due_at at time zone org.timezone)::date as resolution_due_date_local
from public.tickets t
cross join (select timezone from reporting.install offset 0) org
left join public.users rq on rq.id = t.requester_id
left join public.users asg on asg.id = t.assignee_id
left join public.teams tm on tm.id = t.team_id
left join public.tickets mi on mi.id = t.merged_into_id
cross join lateral (
  select count(*)::int as reopen_count from public.ticket_events e
  where e.ticket_id = t.id and e.type = 'reopened'
) ev
cross join lateral (
  select count(*) filter (where m.author_type = 'agent')::int as agent_public_replies,
         count(*) filter (where m.author_type = 'ai')::int as ai_public_replies
  from public.messages m
  where m.ticket_id = t.id and m.direction = 'out' and m.visibility = 'public' and m.author_type in ('agent', 'ai')
) rp;--> statement-breakpoint

create or replace view reporting_pii.tickets as
select t.id as ticket_id, t.summary, rq.name as requester_name, rq.email as requester_email,
       t.subject
from public.tickets t
left join public.users rq on rq.id = t.requester_id;--> statement-breakpoint

-- Ticket history. The default view hides values that can be personal data:
-- recipient addresses, the AI summary, requester changes and fields marked
-- "Personal data". Meta keeps only an allow-list of structural keys (ids,
-- numbers, states, token counts): anything else, such as AI reasons, search
-- queries, titles or file names, can quote email text, and a key added later
-- stays hidden until it is added here. reporting_pii.ticket_events has the full rows.
create or replace view reporting.ticket_events as
select e.id, e.ticket_id, t.number as ticket_number, e.type, e.actor_type, e.actor_id, e.field,
       case when x.hidden then null else e.old_value end as old_value,
       case when x.hidden then null else e.new_value end as new_value,
       (select coalesce(jsonb_object_agg(m.key, m.value), '{}'::jsonb)
          from jsonb_each(case when jsonb_typeof(e.meta) = 'object' then e.meta else '{}'::jsonb end) m
          where m.key = any (array['via', 'messageId', 'direction', 'visibility', 'authorType', 'authorId', 'step', 'status', 'runId', 'provider', 'model', 'modelCalled', 'inputTokens', 'outputTokens', 'latencyMs', 'actionId', 'actionType', 'action', 'decision', 'confidence', 'articleIds', 'citedArticleIds', 'changedFields', 'cleared', 'linkId', 'mergeId', 'otherNumber', 'primaryNumber', 'secondaryNumber', 'newTicketNumber', 'flattenedFrom', 'runbookId', 'runbookNumber', 'taskKey', 'taskCount', 'closedTasks', 'stakeholderRole', 'role', 'resolvedBy', 'workflowId', 'trigger', 'depth', 'policyId', 'target', 'met', 'pausedSeconds', 'cycle', 'share', 'dueAt', 'resolutionDueAt', 'cutoffFrom', 'cutoffTo', 'mode', 'priority', 'key', 'keyChanged', 'type', 'seed', 'at'])) as meta,
       e.created_at,
       an.actor_name,
       (e.created_at at time zone org.timezone)::date as created_date_local,
       case when x.hidden then null else e.old_value #>> '{}' end as old_value_text,
       case when x.hidden then null else e.new_value #>> '{}' end as new_value_text
from public.ticket_events e
join public.tickets t on t.id = e.ticket_id
cross join (select timezone from reporting.install offset 0) org
cross join lateral (
  select (
    e.type in ('recipient_added', 'recipient_removed')
    or e.field in ('summary', 'requester', 'requester_id', 'recipients')
    or (e.type = 'custom_field_changed' and exists (
      select 1 from public.field_definitions f
      where f.entity = 'ticket' and f.key = e.field and f.sensitive))
  ) as hidden
) x
left join lateral (
  select case
    when e.actor_type = 'user' then (select u.name from public.users u where u.id = case when e.actor_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then e.actor_id::uuid end and u.role in ('agent', 'admin'))
    when e.actor_type = 'workflow' then (select w.name from public.workflows w where w.id = case when e.actor_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then e.actor_id::uuid end)
  end as actor_name
) an on true;--> statement-breakpoint

create or replace view reporting_pii.ticket_events as
select e.id, e.ticket_id, t.number as ticket_number, e.type, e.actor_type, e.actor_id, e.field,
       e.old_value, e.new_value, e.meta, e.created_at,
       an.actor_name,
       (e.created_at at time zone org.timezone)::date as created_date_local,
       e.old_value #>> '{}' as old_value_text,
       e.new_value #>> '{}' as new_value_text
from public.ticket_events e
join public.tickets t on t.id = e.ticket_id
cross join (select timezone from reporting.install offset 0) org
left join lateral (
  select case
    when e.actor_type = 'user' then (select u.name from public.users u where u.id = case when e.actor_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then e.actor_id::uuid end)
    when e.actor_type = 'workflow' then (select w.name from public.workflows w where w.id = case when e.actor_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then e.actor_id::uuid end)
  end as actor_name
) an on true;--> statement-breakpoint

-- One row per ticket per custom field value. Fields marked "Personal data"
-- are in reporting_pii.custom_fields_flat instead.
create or replace view reporting.custom_fields_flat as
select t.id as ticket_id, t.number as ticket_number,
       f.key as field_key, f.label as field_label, f.type as field_type,
       coalesce(arr.value, kv.value #>> '{}') as value_text,
       coalesce(opt.label, arr.value, kv.value #>> '{}') as value_label
from public.tickets t
cross join lateral jsonb_each(t.custom) as kv(key, value)
join public.field_definitions f on f.entity = 'ticket' and f.key = kv.key and not f.sensitive
left join lateral jsonb_array_elements_text(
  case when jsonb_typeof(kv.value) = 'array' then kv.value else '[]'::jsonb end
) as arr(value) on true
left join lateral (
  select o->>'label' as label from jsonb_array_elements(f.options) o
  where o->>'value' = coalesce(arr.value, kv.value #>> '{}') limit 1
) opt on true
where jsonb_typeof(kv.value) <> 'array' or arr.value is not null;--> statement-breakpoint

create or replace view reporting_pii.custom_fields_flat as
select t.id as ticket_id, t.number as ticket_number,
       f.key as field_key, f.label as field_label, f.type as field_type,
       coalesce(arr.value, kv.value #>> '{}') as value_text,
       coalesce(opt.label, arr.value, kv.value #>> '{}') as value_label
from public.tickets t
cross join lateral jsonb_each(t.custom) as kv(key, value)
join public.field_definitions f on f.entity = 'ticket' and f.key = kv.key and f.sensitive
left join lateral jsonb_array_elements_text(
  case when jsonb_typeof(kv.value) = 'array' then kv.value else '[]'::jsonb end
) as arr(value) on true
left join lateral (
  select o->>'label' as label from jsonb_array_elements(f.options) o
  where o->>'value' = coalesce(arr.value, kv.value #>> '{}') limit 1
) opt on true
where jsonb_typeof(kv.value) <> 'array' or arr.value is not null;--> statement-breakpoint

-- Two rows per ticket, one per SLA target, for the current cycle. History
-- across reopens stays in ticket_events (sla_applied, sla_met, ...).
create or replace view reporting.sla_results as
select t.id as ticket_id, t.number as ticket_number, t.sla_policy_id,
       tg.target, tg.due_at, tg.warn_at, tg.achieved_at, tg.breached,
       case
         when tg.due_at is null then 'no_target'
         when tg.achieved_at is not null and tg.achieved_at <= tg.due_at then 'met'
         when tg.breached then 'breached'
         when t.sla_paused_at is not null then 'paused'
         else 'running'
       end as state,
       case when tg.due_at is not null
         then extract(epoch from tg.due_at - coalesce(tg.achieved_at, now()))::bigint end as seconds_to_spare
from public.tickets t
cross join lateral (values
  ('first_response', t.first_response_due_at, t.first_response_warn_at, t.first_response_at, t.first_response_breached),
  ('resolution', t.resolution_due_at, t.resolution_warn_at, t.resolved_at, t.resolution_breached)
) as tg(target, due_at, warn_at, achieved_at, breached);--> statement-breakpoint

create or replace view reporting.ai_model_prices as
select model, input_per_million, output_per_million, updated_at
from public.ai_model_prices;--> statement-breakpoint

-- One row per AI step. Never the prompt summary, the output or the error:
-- they can quote email text. cost_usd is null when the model has no price.
create or replace view reporting.ai_runs as
select r.id, r.ticket_id, r.step, r.provider, r.model, r.input_tokens, r.output_tokens,
       r.latency_ms, r.status, r.created_at,
       round((r.input_tokens * p.input_per_million + r.output_tokens * p.output_per_million) / 1000000.0, 6) as cost_usd,
       (r.created_at at time zone org.timezone)::date as created_date_local
from public.ai_runs r
cross join (select timezone from reporting.install offset 0) org
left join public.ai_model_prices p on p.model = r.model;--> statement-breakpoint

-- One row per KB article cited by an AI answer.
create or replace view reporting.kb_citations as
select r.id as ai_run_id, r.ticket_id, c.value::uuid as article_id,
       r.output->>'decision' as decision,
       case when jsonb_typeof(r.output->'confidence') = 'number' then (r.output->>'confidence')::numeric end as confidence,
       r.created_at,
       (r.created_at at time zone org.timezone)::date as created_date_local
from public.ai_runs r
cross join (select timezone from reporting.install offset 0) org
cross join lateral jsonb_array_elements_text(
  case when jsonb_typeof(r.output->'cited_article_ids') = 'array' then r.output->'cited_article_ids' else '[]'::jsonb end
) as c(value)
where r.step = 'reply'
  and c.value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';--> statement-breakpoint

-- Dimensions.
create or replace view reporting.agents as
select u.id as user_id, u.name, u.role, u.created_at
from public.users u
where u.role in ('agent', 'admin');--> statement-breakpoint

create or replace view reporting.teams as
select tm.id, tm.name, tm.parent_id, p.name as parent_name, tm.is_default, tm.archived_at, tm.position
from public.teams tm
left join public.teams p on p.id = tm.parent_id;--> statement-breakpoint

create or replace view reporting.team_members as
select team_id, user_id, role from public.team_members;--> statement-breakpoint

create or replace view reporting.sla_policies as
select s.id, s.name, s.enabled, s.is_default, s.position, s.calendar_id,
       c.name as calendar_name, c.timezone as calendar_timezone, s.targets
from public.sla_policies s
left join public.business_calendars c on c.id = s.calendar_id;--> statement-breakpoint

create or replace view reporting.kb_articles as
select a.id, a.title, a.published, a.author_id, a.created_at, a.updated_at,
       case when btrim(a.body_md) = '' then 0
            else coalesce(array_length(regexp_split_to_array(btrim(a.body_md), '\s+'), 1), 0) end as word_count
from public.kb_articles a;--> statement-breakpoint

create or replace view reporting.custom_field_definitions as
select f.key, f.label, f.type, 'cf_' || f.key as column_name, f.depends_on, f.position,
       (f.archived_at is not null) as archived, f.visible_to_requester, f.ai_fillable, f.sensitive
from public.field_definitions f
where f.entity = 'ticket';--> statement-breakpoint

create or replace view reporting.custom_field_options as
select f.key as field_key, o.opt->>'value' as value, o.opt->>'label' as label,
       o.opt->>'parent' as parent, o.sort::int as sort
from public.field_definitions f
cross join lateral jsonb_array_elements(
  case when jsonb_typeof(f.options) = 'array' then f.options else '[]'::jsonb end
) with ordinality as o(opt, sort)
where f.entity = 'ticket';--> statement-breakpoint

-- A date table: from the first ticket's local date to a year after today.
create or replace view reporting.dates as
select d::date as date,
       extract(year from d)::int as year,
       extract(quarter from d)::int as quarter,
       extract(month from d)::int as month,
       trim(to_char(d, 'Month')) as month_name,
       extract(isoyear from d)::int as iso_year,
       extract(week from d)::int as iso_week,
       extract(isodow from d)::int as day_of_week,
       trim(to_char(d, 'Day')) as day_name,
       (extract(isodow from d) >= 6) as is_weekend
from (select timezone from reporting.install offset 0) org
cross join lateral generate_series(
  coalesce((select min(t.created_at at time zone org.timezone)::date from public.tickets t), (now() at time zone org.timezone)::date)::timestamp,
  ((now() at time zone org.timezone)::date + interval '1 year')::timestamp,
  interval '1 day'
) as d;--> statement-breakpoint

-- Personal data, only readable once an admin shares it.
create or replace view reporting_pii.requesters as
select u.id as user_id, u.name, u.email, u.role, u.created_at
from public.users u;--> statement-breakpoint

create or replace view reporting_pii.messages as
select m.id, m.ticket_id, m.direction, m.visibility, m.author_type, m.author_id, m.channel,
       m.body_text, m.created_at
from public.messages m;--> statement-breakpoint

-- Typed custom field columns, one per field. The app rebuilds both of these
-- with lib/reporting/custom-view.ts whenever a field is added or its
-- "Personal data" flag changes, and the sweep repairs them if they drift.
-- This first version has no field columns yet.
create or replace view reporting.ticket_custom as
select t.id as ticket_id, t.number as ticket_number from public.tickets t;--> statement-breakpoint
create or replace view reporting_pii.ticket_custom as
select t.id as ticket_id, t.number as ticket_number from public.tickets t;--> statement-breakpoint

-- Installs that set up the reporting role by hand (docs/reporting-views.md
-- before v1.4) lost the grant on reporting.tickets when it was recreated
-- above. Give it back, but only where that role already had this database's
-- reporting schema: roles are shared by every database on a server, and
-- another Unseat database there must not gain a reader by being migrated.
-- Personal data stays unshared until an admin opts in.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'unseat_reporting')
     and has_schema_privilege('unseat_reporting', 'reporting', 'USAGE') then
    execute 'grant select on all tables in schema reporting to unseat_reporting';
  end if;
exception when others then
  raise notice 'Could not re-grant reporting views to unseat_reporting: %', sqlerrm;
end $$;
