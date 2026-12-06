CREATE TABLE "ticket_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"type" text NOT NULL,
	"created_by_type" text NOT NULL,
	"created_by" text,
	"removed_at" timestamp with time zone,
	"removed_by" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_links_not_self" CHECK ("ticket_links"."source_id" <> "ticket_links"."target_id")
);
--> statement-breakpoint
CREATE TABLE "runbook_intake_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kinds" text[] DEFAULT '{onboarding,offboarding}'::text[] NOT NULL,
	"default_template_ids" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"token_hash" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runbook_intake_links_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "runbook_stakeholders" (
	"runbook_id" uuid NOT NULL,
	"role" text NOT NULL,
	"name" text,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runbook_stakeholders_runbook_id_role_pk" PRIMARY KEY("runbook_id","role")
);
--> statement-breakpoint
CREATE TABLE "runbook_task_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"stakeholder_email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runbook_task_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "runbook_template_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"body_md" text DEFAULT '' NOT NULL,
	"owner_kind" text DEFAULT 'department' NOT NULL,
	"owner_team_id" uuid,
	"owner_user_id" uuid,
	"owner_stakeholder_role" text,
	"offset_days" integer DEFAULT 0 NOT NULL,
	"due_time" time,
	"depends_on" text[] DEFAULT '{}'::text[] NOT NULL,
	"conditions" jsonb DEFAULT '{"all":[]}'::jsonb NOT NULL,
	"day1_blocking" boolean DEFAULT false NOT NULL,
	"is_approval" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runbook_template_tasks_key_format" CHECK ("runbook_template_tasks"."key" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "runbook_template_tasks_owner_kind_check" CHECK ("runbook_template_tasks"."owner_kind" in ('department', 'agent', 'stakeholder'))
);
--> statement-breakpoint
CREATE TABLE "runbook_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"conditions" jsonb DEFAULT '{"all":[]}'::jsonb NOT NULL,
	"confidential_default" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runbook_templates_kind_check" CHECK ("runbook_templates"."kind" in ('onboarding', 'offboarding')),
	CONSTRAINT "runbook_templates_name_length" CHECK (char_length("runbook_templates"."name") between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "runbooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"template_id" uuid,
	"template_version" integer,
	"kind" text NOT NULL,
	"state" text DEFAULT 'requested' NOT NULL,
	"subject" jsonb NOT NULL,
	"subject_user_id" uuid,
	"anchor_date" date NOT NULL,
	"cutoff_at" timestamp with time zone,
	"timezone" text,
	"intake_link_id" uuid,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runbooks_ticket_id_unique" UNIQUE("ticket_id"),
	CONSTRAINT "runbooks_state_check" CHECK ("runbooks"."state" in ('requested', 'active', 'complete', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "created_via" text DEFAULT 'email' NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "confidential" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "runbook_id" uuid;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "task_key" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "blocked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_source_id_tickets_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_target_id_tickets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbook_intake_links" ADD CONSTRAINT "runbook_intake_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbook_stakeholders" ADD CONSTRAINT "runbook_stakeholders_runbook_id_runbooks_id_fk" FOREIGN KEY ("runbook_id") REFERENCES "public"."runbooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbook_task_tokens" ADD CONSTRAINT "runbook_task_tokens_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbook_template_tasks" ADD CONSTRAINT "runbook_template_tasks_template_id_runbook_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."runbook_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbook_template_tasks" ADD CONSTRAINT "runbook_template_tasks_owner_team_id_teams_id_fk" FOREIGN KEY ("owner_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbook_template_tasks" ADD CONSTRAINT "runbook_template_tasks_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbooks" ADD CONSTRAINT "runbooks_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbooks" ADD CONSTRAINT "runbooks_template_id_runbook_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."runbook_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbooks" ADD CONSTRAINT "runbooks_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runbooks" ADD CONSTRAINT "runbooks_intake_link_id_runbook_intake_links_id_fk" FOREIGN KEY ("intake_link_id") REFERENCES "public"."runbook_intake_links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_links_active_uidx" ON "ticket_links" USING btree ("source_id","target_id","type") WHERE "ticket_links"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "ticket_links_target_idx" ON "ticket_links" USING btree ("target_id","type");--> statement-breakpoint
CREATE INDEX "runbook_task_tokens_ticket_idx" ON "runbook_task_tokens" USING btree ("ticket_id");--> statement-breakpoint
CREATE UNIQUE INDEX "runbook_template_tasks_key_uidx" ON "runbook_template_tasks" USING btree ("template_id","version","key");--> statement-breakpoint
CREATE INDEX "runbooks_state_idx" ON "runbooks" USING btree ("state");--> statement-breakpoint
CREATE INDEX "runbooks_anchor_idx" ON "runbooks" USING btree ("anchor_date");--> statement-breakpoint
CREATE INDEX "tickets_runbook_idx" ON "tickets" USING btree ("runbook_id");--> statement-breakpoint
CREATE INDEX "tickets_due_at_idx" ON "tickets" USING btree ("due_at") WHERE "tickets"."due_at" is not null;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_runbook_id_runbooks_id_fk" FOREIGN KEY ("runbook_id") REFERENCES "public"."runbooks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Existing tickets: email when the first message came in by email, else typed by an agent.
UPDATE "tickets" t SET "created_via" = CASE
  WHEN t."channel" = 'email' AND EXISTS (
    SELECT 1 FROM "messages" m WHERE m."ticket_id" = t."id" AND m."direction" = 'in'
      AND m."created_at" = (SELECT min(m2."created_at") FROM "messages" m2 WHERE m2."ticket_id" = t."id")
  ) THEN 'email' ELSE 'agent' END;--> statement-breakpoint
-- Starter templates every install gets (fixed ids, "if missing", so a deleted
-- or edited template is never put back). Department tasks go to the default
-- department; admins re-point them. Offsets are business days from the start
-- date (onboarding) or the last working day (offboarding). An offboarding task
-- on the last day with no time is due at the runbook's cut-off.
INSERT INTO "runbook_templates" ("id", "kind", "name", "description", "confidential_default", "position") VALUES
  ('00000000-0000-4000-8000-00000000d001', 'onboarding', 'Standard onboarding', 'Accounts, laptop, access and first-month check-ins for a new starter.', false, 0),
  ('00000000-0000-4000-8000-00000000d002', 'offboarding', 'Standard offboarding', 'A planned exit: handover decisions, access removed at the cut-off, assets back, account deleted after 30 days.', false, 1),
  ('00000000-0000-4000-8000-00000000d003', 'offboarding', 'Urgent offboarding', 'An immediate, confidential exit: access removed first, everything else after.', true, 2)
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
INSERT INTO "runbook_template_tasks"
  ("template_id", "version", "key", "title", "body_md", "owner_kind", "owner_team_id", "owner_stakeholder_role", "offset_days", "depends_on", "day1_blocking", "is_approval", "position")
SELECT t.template_id::uuid, 1, t.key, t.title, t.body, t.owner_kind,
       CASE WHEN t.owner_kind = 'department' THEN '00000000-0000-4000-8000-00000000c001'::uuid END,
       t.role, t.offset_days, t.depends::text[], t.day1, t.approval, t.pos
FROM (VALUES
  -- Standard onboarding
  ('00000000-0000-4000-8000-00000000d001', 'manager_approval', 'Approve role, access and equipment', 'Confirm the job title, the apps and groups this person needs, and the laptop and phone they should get.', 'stakeholder', 'manager', -10, '{}', false, true, 0),
  ('00000000-0000-4000-8000-00000000d001', 'hr_paperwork', 'Contract, payroll and benefits paperwork', 'Send the contract, payroll forms, benefits enrolment and policy acknowledgements.', 'stakeholder', 'hr', -10, '{}', false, false, 1),
  ('00000000-0000-4000-8000-00000000d001', 'order_laptop', 'Order and image the laptop', 'Order the approved device early: lead times can run to weeks. Image it with the standard build.', 'department', NULL, -9, '{manager_approval}', true, false, 2),
  ('00000000-0000-4000-8000-00000000d001', 'create_account', 'Create the account and assign a license', 'Microsoft 365 admin center: Users > Active users > Add a user. Use the approved name and title, set the manager, and assign the license.', 'department', NULL, -5, '{manager_approval}', true, false, 3),
  ('00000000-0000-4000-8000-00000000d001', 'add_groups', 'Add groups, distribution lists and Teams', 'Add the security groups, distribution lists and Teams the manager approved. Scope access to the role; do not copy another user''s permissions.', 'department', NULL, -5, '{create_account}', true, false, 4),
  ('00000000-0000-4000-8000-00000000d001', 'prepare_mfa', 'Prepare MFA and first sign-in', 'Require MFA registration at first sign-in, and create a Temporary Access Pass if you use them.', 'department', NULL, -3, '{create_account}', true, false, 5),
  ('00000000-0000-4000-8000-00000000d001', 'enroll_device', 'Enroll the laptop in device management', 'Enroll the laptop in Intune (or your device management), check compliance, and install the standard apps.', 'department', NULL, -3, '{order_laptop,create_account}', true, false, 6),
  ('00000000-0000-4000-8000-00000000d001', 'facilities_setup', 'Badge, desk and parking', 'Print the badge, assign a desk and arrange parking if needed.', 'stakeholder', 'facilities', -3, '{}', true, false, 7),
  ('00000000-0000-4000-8000-00000000d001', 'manager_day1', 'Day 1 agenda and buddy', 'Plan the first day and week, and name a buddy.', 'stakeholder', 'manager', -2, '{}', false, false, 8),
  ('00000000-0000-4000-8000-00000000d001', 'deliver_credentials', 'Deliver first-day credentials', 'Send sign-in details to the personal email on the runbook, or hand them over on Day 1. Never send a password in the same email as the username.', 'department', NULL, -1, '{create_account,prepare_mfa}', true, false, 9),
  ('00000000-0000-4000-8000-00000000d001', 'day1_check', 'Day 1 check', 'With the new starter: sign-in, MFA, email, Teams, laptop, printers and the main apps all work.', 'department', NULL, 0, '{deliver_credentials,enroll_device}', false, false, 10),
  ('00000000-0000-4000-8000-00000000d001', 'finance_setup', 'Cost center, card and expenses', 'Set the cost center, order a card if needed, and set up expenses.', 'stakeholder', 'finance', 2, '{}', false, false, 11),
  ('00000000-0000-4000-8000-00000000d001', 'checkin_30', '30-day check-in', 'Check in with the new starter and the manager: missing access, training, equipment.', 'stakeholder', 'manager', 21, '{}', false, false, 12),
  -- Standard offboarding
  ('00000000-0000-4000-8000-00000000d002', 'manager_decisions', 'Decide mailbox, OneDrive and asset handover', 'Who gets the mailbox and OneDrive files, whether email forwards and for how long, and which devices come back or move to a successor.', 'stakeholder', 'manager', -5, '{}', false, false, 0),
  ('00000000-0000-4000-8000-00000000d002', 'hr_final_pay', 'Final pay, benefits and exit interview', 'Final pay, benefits end date and the exit interview.', 'stakeholder', 'hr', -3, '{}', false, false, 1),
  ('00000000-0000-4000-8000-00000000d002', 'plan_asset_return', 'Arrange device and badge return', 'Arrange the laptop, phone, badge and keys return. Remote staff need a box and a tracked return label.', 'department', NULL, -3, '{}', false, false, 2),
  ('00000000-0000-4000-8000-00000000d002', 'block_signin', 'Block sign-in and revoke sessions', 'Microsoft 365 admin center: the user > Block sign-in, then Sign out of all sessions. Due at the cut-off time.', 'department', NULL, 0, '{}', false, false, 3),
  ('00000000-0000-4000-8000-00000000d002', 'reset_password', 'Reset the password and remove MFA methods', 'Reset the password to a random value and delete the registered authentication methods.', 'department', NULL, 0, '{block_signin}', false, false, 4),
  ('00000000-0000-4000-8000-00000000d002', 'remove_groups', 'Remove groups, distribution lists and delegates', 'Remove group and distribution list memberships and any mailbox delegates. Note them in the task first for the record.', 'department', NULL, 0, '{block_signin}', false, false, 5),
  ('00000000-0000-4000-8000-00000000d002', 'convert_mailbox', 'Convert the mailbox to shared or set forwarding', 'Exchange admin center: convert to a shared mailbox or set forwarding as the manager decided, give the successor access, and hide it from the address book.', 'department', NULL, 0, '{manager_decisions,block_signin}', false, false, 6),
  ('00000000-0000-4000-8000-00000000d002', 'saas_sweep', 'Remove access to apps outside single sign-on', 'Remove the person from apps that the identity block does not reach (shared logins, SaaS admin consoles).', 'department', NULL, 1, '{block_signin}', false, false, 7),
  ('00000000-0000-4000-8000-00000000d002', 'transfer_onedrive', 'Transfer OneDrive files', 'Give the successor access to the OneDrive files, or move them, as the manager decided.', 'department', NULL, 1, '{manager_decisions}', false, false, 8),
  ('00000000-0000-4000-8000-00000000d002', 'remove_licenses', 'Remove licenses', 'Remove the licenses once the mailbox and files are handled.', 'department', NULL, 2, '{convert_mailbox,transfer_onedrive}', false, false, 9),
  ('00000000-0000-4000-8000-00000000d002', 'collect_devices', 'Collect and wipe returned devices', 'Check every device came back, wipe it and update the asset records.', 'department', NULL, 3, '{plan_asset_return}', false, false, 10),
  ('00000000-0000-4000-8000-00000000d002', 'finance_close', 'Cancel card and close expenses', 'Cancel the corporate card and close open expenses.', 'stakeholder', 'finance', 3, '{}', false, false, 11),
  ('00000000-0000-4000-8000-00000000d002', 'delete_account', 'Delete the account (after 30 days)', 'Delete the user once the retention period is over and nothing still depends on the account. Deletion is never automatic.', 'department', NULL, 22, '{remove_licenses}', false, false, 12),
  -- Urgent offboarding (confidential by default; every access task is due at the cut-off)
  ('00000000-0000-4000-8000-00000000d003', 'block_signin', 'Block sign-in and revoke sessions now', 'Microsoft 365 admin center: the user > Block sign-in, then Sign out of all sessions. Do this first.', 'department', NULL, 0, '{}', false, false, 0),
  ('00000000-0000-4000-8000-00000000d003', 'reset_password', 'Reset the password and remove MFA methods', 'Reset the password to a random value and delete the registered authentication methods.', 'department', NULL, 0, '{block_signin}', false, false, 1),
  ('00000000-0000-4000-8000-00000000d003', 'wipe_mobile', 'Remove company data from mobile devices', 'Device management: retire (remove company data from) the person''s phones and tablets.', 'department', NULL, 0, '{block_signin}', false, false, 2),
  ('00000000-0000-4000-8000-00000000d003', 'remove_groups', 'Remove groups, distribution lists and delegates', 'Remove group and distribution list memberships and any mailbox delegates. Note them in the task first for the record.', 'department', NULL, 0, '{block_signin}', false, false, 3),
  ('00000000-0000-4000-8000-00000000d003', 'saas_sweep', 'Remove access to apps outside single sign-on', 'Remove the person from apps that the identity block does not reach (shared logins, SaaS admin consoles).', 'department', NULL, 0, '{block_signin}', false, false, 4),
  ('00000000-0000-4000-8000-00000000d003', 'manager_decisions', 'Decide mailbox, OneDrive and asset handover', 'Who gets the mailbox and OneDrive files, and which devices come back.', 'stakeholder', 'manager', 0, '{}', false, false, 5),
  ('00000000-0000-4000-8000-00000000d003', 'convert_mailbox', 'Convert the mailbox to shared or set forwarding', 'Convert to a shared mailbox or set forwarding as the manager decided, and hide it from the address book.', 'department', NULL, 1, '{manager_decisions,block_signin}', false, false, 6),
  ('00000000-0000-4000-8000-00000000d003', 'transfer_onedrive', 'Transfer OneDrive files', 'Give the successor access to the OneDrive files as the manager decided.', 'department', NULL, 1, '{manager_decisions}', false, false, 7),
  ('00000000-0000-4000-8000-00000000d003', 'collect_devices', 'Recover and wipe devices', 'Recover the laptop, phone, badge and keys; wipe the devices and update the asset records.', 'department', NULL, 2, '{block_signin}', false, false, 8),
  ('00000000-0000-4000-8000-00000000d003', 'remove_licenses', 'Remove licenses', 'Remove the licenses once the mailbox and files are handled.', 'department', NULL, 2, '{convert_mailbox,transfer_onedrive}', false, false, 9),
  ('00000000-0000-4000-8000-00000000d003', 'hr_final_pay', 'Final pay and benefits', 'Final pay and benefits end date.', 'stakeholder', 'hr', 2, '{}', false, false, 10),
  ('00000000-0000-4000-8000-00000000d003', 'delete_account', 'Delete the account (after 30 days)', 'Delete the user once the retention period is over. Deletion is never automatic.', 'department', NULL, 22, '{remove_licenses}', false, false, 11)
) AS t(template_id, key, title, body, owner_kind, role, offset_days, depends, day1, approval, pos)
WHERE NOT EXISTS (SELECT 1 FROM "runbook_template_tasks" x WHERE x."template_id" = t.template_id::uuid);
--> statement-breakpoint

-- A shared "Runbooks" view of runbooks that are requested or running. Task
-- tickets stay out on their own (views leave them out unless a condition asks
-- about them), so this lists the runbook tickets only. Fixed id and "if
-- missing", like the other built-in views.
INSERT INTO "ticket_views" ("id", "name", "visibility", "created_by", "conditions", "sort", "position") VALUES
  ('00000000-0000-4000-8000-00000000a006', 'Runbooks', 'shared', NULL, '{"all":[{"field":"runbook_state","op":"in","value":["requested","active"]}]}', '{}', 5)
ON CONFLICT ("id") DO NOTHING;
