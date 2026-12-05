// Workflows, SLAs, business calendars, the background job queue, agent
// notifications, and API keys (v1.5).

import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { users } from "./auth";
import { tickets } from "./tickets";
import { JOB_STATUSES, NOTIFICATION_TYPES, WORKFLOW_TRIGGERS } from "./enums";

export const workflows = pgTable(
  "workflows",
  {
    id: id(),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    trigger: text("trigger", { enum: WORKFLOW_TRIGGERS }).notNull(),
    // Shapes are defined and validated by zod in lib/workflows.
    conditions: jsonb("conditions").notNull().default({}),
    actions: jsonb("actions").notNull().default([]),
    position: integer("position").notNull().default(0),
    stopProcessing: boolean("stop_processing").notNull().default(false),
    ...timestamps(),
  },
  (t) => [index("workflows_trigger_idx").on(t.trigger, t.position)],
);

export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: id(),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    matched: boolean("matched").notNull(),
    actionsApplied: jsonb("actions_applied").notNull().default([]),
    error: text("error"),
    // Workflows can trigger workflows; depth stops loops (limit 3).
    depth: integer("depth").notNull().default(0),
    // What fired the run, and the event it ran for (a message id, an SLA event id).
    // The unique index below makes a retried job skip rules that already ran.
    trigger: text("trigger", { enum: WORKFLOW_TRIGGERS }).notNull(),
    eventKey: text("event_key"),
    ...timestamps(),
  },
  (t) => [
    index("workflow_runs_ticket_id_idx").on(t.ticketId, t.createdAt),
    uniqueIndex("workflow_runs_event_uidx")
      .on(t.workflowId, t.ticketId, t.eventKey)
      .where(sql`${t.eventKey} is not null`),
  ],
);

// Business hours used to compute SLA due dates.
export const businessCalendars = pgTable("business_calendars", {
  id: id(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull().default("UTC"),
  // e.g. { mon: [{ start: "08:00", end: "17:00" }], ... }
  weeklyHours: jsonb("weekly_hours").notNull().default({}),
  // e.g. [{ date: "2026-12-25", name: "Christmas" }]
  holidays: jsonb("holidays").notNull().default([]),
  ...timestamps(),
});

// First enabled policy (by position) whose conditions match applies. A
// default policy always exists.
export const slaPolicies = pgTable(
  "sla_policies",
  {
    id: id(),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    // Same shape as workflow conditions.
    conditions: jsonb("conditions").notNull().default({}),
    // Per priority: { urgent: { firstResponseMinutes, resolutionMinutes }, ... }
    targets: jsonb("targets").notNull().default({}),
    calendarId: uuid("calendar_id").references(() => businessCalendars.id),
    escalations: jsonb("escalations").notNull().default({}),
    // The fallback policy: matches every ticket, can't be disabled or deleted.
    // Marked explicitly so renaming or reordering it can't lose it.
    isDefault: boolean("is_default").notNull().default(false),
    ...timestamps(),
  },
  // At most one default; creating it twice at once fails instead of duplicating.
  (t) => [uniqueIndex("sla_policies_one_default_uidx").on(t.isDefault).where(sql`${t.isDefault}`)],
);

// Retry queue drained by /api/internal/sweep (Rule 5).
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull().default({}),
    status: text("status", { enum: JOB_STATUSES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    // Unique so the same work is never queued twice.
    idempotencyKey: text("idempotency_key").notNull().unique(),
    lastError: text("last_error"),
    ...timestamps(),
  },
  (t) => [index("jobs_status_run_after_idx").on(t.status, t.runAfter)],
);

// Emails sent to agents. The Message-ID contains an unguessable token, which
// is how an agent's email reply is verified (prod spec Section 9). The
// idempotency key makes SLA escalation emails go out exactly once.
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    type: text("type", { enum: NOTIFICATION_TYPES }).notNull(),
    emailMessageId: text("email_message_id").notNull().unique(),
    // The unguessable part of the Message-ID, also carried in the Reply-To
    // address (support+n-<token>@...). Indexed so a reply finds its
    // notification without scanning (docs/decisions.md D48).
    replyToken: text("reply_token").unique(),
    // The email provider's own id for the sent message, for support lookups.
    providerMessageId: text("provider_message_id"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // Why a notification was not sent (e.g. { skipped: "opted_out" }). Never secrets.
    meta: jsonb("meta").notNull().default({}),
    ...timestamps(),
  },
  (t) => [index("notifications_ticket_user_idx").on(t.ticketId, t.userId)],
);

// API keys for the v1.5 REST API. Only a hash is stored; the key is shown once.
export const apiKeys = pgTable("api_keys", {
  id: id(),
  name: text("name").notNull(),
  prefix: text("prefix").notNull().unique(),
  hash: text("hash").notNull(),
  scopes: text("scopes").array().notNull().default([]),
  createdBy: uuid("created_by").references(() => users.id),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  ...timestamps(),
});
