// HR Runbooks: onboarding and offboarding (v1.2).
//
// A runbook is a ticket (the "runbook ticket") with one task ticket per step,
// linked through ticket_links (parent_of). Templates hold the steps; starting
// a runbook copies the steps of one template version into task tickets, each
// with its own due date counted in business days from one key date (the
// start date, or the last working day). Later template edits never change a
// runbook that is already running.
//
// People without a login (HR, managers, facilities) work their tasks through
// emailed one-task links; HR can ask for a runbook through a signed intake
// form. Both store only a hash of the link's secret.

import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, time, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { users } from "./auth";
import { teams } from "./teams";
import { tickets } from "./tickets";
import { RUNBOOK_KINDS, RUNBOOK_OWNER_KINDS, RUNBOOK_STAKEHOLDER_ROLES, RUNBOOK_STATES } from "./enums";

/** The person a runbook is about, as typed by an agent or the intake form (untrusted text). */
export type RunbookSubject = {
  name: string;
  title?: string;
  department?: string;
  managerName?: string;
  managerEmail?: string;
  location?: string;
  employmentType?: string;
  /** A joiner has no work account yet; this is where their first emails go. */
  personalEmail?: string;
  equipment?: string;
  notes?: string;
};

export const runbookTemplates = pgTable(
  "runbook_templates",
  {
    id: id(),
    kind: text("kind", { enum: RUNBOOK_KINDS }).notNull(),
    name: text("name").notNull(),
    description: text("description"),
    // Workflow condition format; reserved for variants by role, region or client.
    conditions: jsonb("conditions").$type<Record<string, unknown>>().notNull().default({ all: [] }),
    confidentialDefault: boolean("confidential_default").notNull().default(false),
    // Bumped on every save of the task list; runbooks record the version they started from.
    version: integer("version").notNull().default(1),
    position: integer("position").notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("runbook_templates_kind_check", sql`${t.kind} in ('onboarding', 'offboarding')`),
    check("runbook_templates_name_length", sql`char_length(${t.name}) between 1 and 120`),
  ],
);

// One row per task per template version, so a running runbook can always be
// traced back to exactly the steps it started with.
export const runbookTemplateTasks = pgTable(
  "runbook_template_tasks",
  {
    id: id(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => runbookTemplates.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    // Stable slug within a template; dependencies refer to it.
    key: text("key").notNull(),
    title: text("title").notNull(),
    // Instructions shown on the task, e.g. the exact admin-center steps.
    bodyMd: text("body_md").notNull().default(""),
    ownerKind: text("owner_kind", { enum: RUNBOOK_OWNER_KINDS }).notNull().default("department"),
    ownerTeamId: uuid("owner_team_id").references(() => teams.id),
    ownerUserId: uuid("owner_user_id").references(() => users.id),
    ownerStakeholderRole: text("owner_stakeholder_role", { enum: RUNBOOK_STAKEHOLDER_ROLES }),
    // Business days from the key date; negative is before it.
    offsetDays: integer("offset_days").notNull().default(0),
    // Optional local time of day (a cut-off task at 17:00, say).
    dueTime: time("due_time"),
    dependsOn: text("depends_on").array().notNull().default(sql`'{}'::text[]`),
    conditions: jsonb("conditions").$type<Record<string, unknown>>().notNull().default({ all: [] }),
    // Must be done before Day 1; drives the readiness check.
    day1Blocking: boolean("day1_blocking").notNull().default(false),
    isApproval: boolean("is_approval").notNull().default(false),
    position: integer("position").notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("runbook_template_tasks_key_uidx").on(t.templateId, t.version, t.key),
    check("runbook_template_tasks_key_format", sql`${t.key} ~ '^[a-z][a-z0-9_]*$'`),
    check("runbook_template_tasks_owner_kind_check", sql`${t.ownerKind} in ('department', 'agent', 'stakeholder')`),
  ],
);

export const runbooks = pgTable(
  "runbooks",
  {
    id: id(),
    // The runbook ticket. Its tasks point back here through tickets.runbook_id.
    ticketId: uuid("ticket_id")
      .notNull()
      .unique()
      .references(() => tickets.id, { onDelete: "cascade" }),
    templateId: uuid("template_id").references(() => runbookTemplates.id),
    templateVersion: integer("template_version"),
    kind: text("kind", { enum: RUNBOOK_KINDS }).notNull(),
    state: text("state", { enum: RUNBOOK_STATES }).notNull().default("requested"),
    subject: jsonb("subject").$type<RunbookSubject>().notNull(),
    // Set once the person has a user record (a joiner's new account, a leaver's existing one).
    subjectUserId: uuid("subject_user_id").references(() => users.id),
    // Start date (onboarding) or last working day (offboarding).
    anchorDate: date("anchor_date").notNull(),
    // Exact moment access must end (offboarding).
    cutoffAt: timestamp("cutoff_at", { withTimezone: true }),
    // The business calendar's time zone, recorded at start so due dates stay put.
    timezone: text("timezone"),
    intakeLinkId: uuid("intake_link_id").references(() => runbookIntakeLinks.id),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("runbooks_state_check", sql`${t.state} in ('requested', 'active', 'complete', 'cancelled')`),
    index("runbooks_state_idx").on(t.state),
    index("runbooks_anchor_idx").on(t.anchorDate),
  ],
);

// HR, the manager, facilities and finance for one runbook: people who may
// not have a login and get emailed task links.
export const runbookStakeholders = pgTable(
  "runbook_stakeholders",
  {
    runbookId: uuid("runbook_id")
      .notNull()
      .references(() => runbooks.id, { onDelete: "cascade" }),
    role: text("role", { enum: RUNBOOK_STAKEHOLDER_ROLES }).notNull(),
    name: text("name"),
    email: text("email").notNull(),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.runbookId, t.role] })],
);

// One emailed link per task per stakeholder. Only a hash is stored; the link
// is the secret and is never logged.
export const runbookTaskTokens = pgTable(
  "runbook_task_tokens",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    stakeholderEmail: text("stakeholder_email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [index("runbook_task_tokens_ticket_idx").on(t.ticketId)],
);

// Signed intake form links an admin hands to HR or an MSP client. A
// submission creates a requested runbook that an agent reviews and starts.
export const runbookIntakeLinks = pgTable("runbook_intake_links", {
  id: id(),
  name: text("name").notNull(),
  kinds: text("kinds").array().notNull().default(sql`'{onboarding,offboarding}'::text[]`),
  // Template to suggest per kind, e.g. { "onboarding": "<uuid>" }.
  defaultTemplateIds: jsonb("default_template_ids").$type<Record<string, string>>().notNull().default({}),
  tokenHash: text("token_hash").notNull().unique(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  ...timestamps(),
});
