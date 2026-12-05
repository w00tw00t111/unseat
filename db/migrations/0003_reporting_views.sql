-- Read-only views for BI tools (Power BI, Metabase, Excel). See docs/reporting-views.md.
-- No message bodies and no secrets. The views run with their owner's rights, so a role
-- granted SELECT on the reporting schema can read them without any access to public.*.
create schema if not exists reporting;--> statement-breakpoint

create or replace view reporting.tickets as
select t.id, t.number, t.subject, t.status, t.priority, t.category, t.tags, t.channel,
       t.requester_id, rq.name as requester_name, rq.email as requester_email,
       t.assignee_id, asg.name as assignee_name,
       t.ai_state, t.resolved_by, t.summary,
       t.created_at, t.updated_at, t.first_response_at, t.resolved_at,
       extract(epoch from t.first_response_at - t.created_at)::bigint as first_response_seconds,
       extract(epoch from t.resolved_at - t.created_at)::bigint as resolution_seconds,
       t.sla_policy_id, t.first_response_due_at, t.resolution_due_at,
       t.first_response_warn_at, t.resolution_warn_at,
       t.first_response_breached, t.resolution_breached, t.sla_paused_seconds,
       t.custom
from public.tickets t
left join public.users rq on rq.id = t.requester_id
left join public.users asg on asg.id = t.assignee_id;--> statement-breakpoint

create or replace view reporting.ticket_events as
select e.id, e.ticket_id, t.number as ticket_number, e.type, e.actor_type, e.actor_id,
       e.field, e.old_value, e.new_value, e.meta, e.created_at
from public.ticket_events e
join public.tickets t on t.id = e.ticket_id;--> statement-breakpoint

-- One row per ticket per custom field value (multi-select: one row per chosen value).
create or replace view reporting.custom_fields_flat as
select t.id as ticket_id, t.number as ticket_number,
       f.key as field_key, f.label as field_label, f.type as field_type,
       coalesce(arr.value, kv.value #>> '{}') as value_text,
       coalesce(opt.label, arr.value, kv.value #>> '{}') as value_label
from public.tickets t
cross join lateral jsonb_each(t.custom) as kv(key, value)
join public.field_definitions f on f.entity = 'ticket' and f.key = kv.key
left join lateral jsonb_array_elements_text(
  case when jsonb_typeof(kv.value) = 'array' then kv.value else '[]'::jsonb end
) as arr(value) on true
left join lateral (
  select o->>'label' as label from jsonb_array_elements(f.options) o
  where o->>'value' = coalesce(arr.value, kv.value #>> '{}') limit 1
) opt on true
where jsonb_typeof(kv.value) <> 'array' or arr.value is not null;
