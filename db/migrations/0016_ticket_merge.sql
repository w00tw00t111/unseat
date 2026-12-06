CREATE TABLE "ticket_recipients" (
	"ticket_id" uuid NOT NULL,
	"address" text NOT NULL,
	"name" text,
	"reason" text NOT NULL,
	"added_by_type" text,
	"added_by" text,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_recipients_ticket_id_address_pk" PRIMARY KEY("ticket_id","address")
);
--> statement-breakpoint
CREATE TABLE "ticket_merges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"primary_id" uuid NOT NULL,
	"secondary_id" uuid NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"action_id" uuid,
	"moved_message_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"moved_attachment_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"added_recipients" text[] DEFAULT '{}'::text[] NOT NULL,
	"added_collaborators" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"added_tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"field_changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"secondary_before" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notification_message_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"unmerged_at" timestamp with time zone,
	"unmerged_by_type" text,
	"unmerged_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "merged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "search" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('english', coalesce("tickets"."subject", '')), 'A') || setweight(to_tsvector('english', coalesce("tickets"."summary", '')), 'B')) STORED;--> statement-breakpoint
ALTER TABLE "ticket_recipients" ADD CONSTRAINT "ticket_recipients_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_merges" ADD CONSTRAINT "ticket_merges_primary_id_tickets_id_fk" FOREIGN KEY ("primary_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_merges" ADD CONSTRAINT "ticket_merges_secondary_id_tickets_id_fk" FOREIGN KEY ("secondary_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_merges" ADD CONSTRAINT "ticket_merges_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_merges_active_secondary_uidx" ON "ticket_merges" USING btree ("secondary_id") WHERE "ticket_merges"."unmerged_at" is null;--> statement-breakpoint
CREATE INDEX "ticket_merges_primary_idx" ON "ticket_merges" USING btree ("primary_id");--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_merged_into_id_tickets_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tickets_merged_into_idx" ON "tickets" USING btree ("merged_into_id") WHERE "tickets"."merged_into_id" is not null;--> statement-breakpoint
CREATE INDEX "tickets_search_gin_idx" ON "tickets" USING gin ("search");--> statement-breakpoint

-- Reporting views (docs/reporting-views.md). Views are a contract for BI
-- tools, so new columns go at the end and nothing is renamed or removed.
-- A merged ticket is a duplicate, not a separate issue: filter with
-- "where not is_merged" to count distinct issues.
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
       t.custom,
       t.merged_into_id, mi.number as merged_into_number, t.merged_at,
       (t.merged_into_id is not null) as is_merged,
       t.created_via
from public.tickets t
left join public.users rq on rq.id = t.requester_id
left join public.users asg on asg.id = t.assignee_id
left join public.tickets mi on mi.id = t.merged_into_id;--> statement-breakpoint

-- Typed links between tickets. No personal data.
create or replace view reporting.ticket_links as
select l.id, l.source_id, s.number as source_number, l.target_id, tg.number as target_number,
       l.type, l.created_by_type, l.created_at, l.removed_at
from public.ticket_links l
join public.tickets s on s.id = l.source_id
join public.tickets tg on tg.id = l.target_id;--> statement-breakpoint

-- One row per merge. Addresses that a merge added are left out on purpose.
create or replace view reporting.ticket_merges as
select m.id, m.primary_id, m.secondary_id, m.actor_type,
       (m.action_id is not null) as from_ai_suggestion,
       coalesce(array_length(m.moved_message_ids, 1), 0) as moved_message_count,
       m.created_at, m.unmerged_at
from public.ticket_merges m;
