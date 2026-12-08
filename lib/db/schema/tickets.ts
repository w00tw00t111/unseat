// Tickets, their messages, attachments, and the append-only event history.
//
// Rule 6: every ticket change writes a ticket_events row. History can't be
// backfilled, so the timeline and reports depend on it from day 1.

import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, timestamps, tsvector } from "./columns";
import { users } from "./auth";
import { teams } from "./teams";
import {
  AI_STATES,
  CHANNELS,
  EVENT_ACTOR_TYPES,
  MESSAGE_AUTHOR_TYPES,
  MESSAGE_DIRECTIONS,
  MESSAGE_VISIBILITIES,
  RESOLVED_BY,
  TICKET_EVENT_TYPES,
  TICKET_LINK_TYPES,
  TICKET_ORIGINS,
  TICKET_PRIORITIES,
  TICKET_RECIPIENT_REASONS,
  TICKET_STATUSES,
  PRESENCE_STATES,
} from "./enums";

type Recipient = { address: string; name?: string };

export const tickets = pgTable(
  "tickets",
  {
    id: id(),
    // Public ticket number shown as #123 and used in URLs, the API and email subjects.
    number: serial("number").notNull().unique(),
    subject: text("subject").notNull(),
    status: text("status", { enum: TICKET_STATUSES }).notNull().default("new"),
    priority: text("priority", { enum: TICKET_PRIORITIES }).notNull().default("normal"),
    category: text("category"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id),
    assigneeId: uuid("assignee_id").references(() => users.id),
    // The team (department) that owns the ticket. Decides which agents see it.
    teamId: uuid("team_id").references(() => teams.id),
    channel: text("channel", { enum: CHANNELS }).notNull().default("email"),
    // AI-written one-paragraph summary shown in the ticket header.
    summary: text("summary"),
    aiState: text("ai_state", { enum: AI_STATES }).notNull().default("none"),
    resolvedBy: text("resolved_by", { enum: RESOLVED_BY }),
    firstResponseAt: timestamp("first_response_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),

    // SLA tracking. Due dates are computed in business time from the policy.
    slaPolicyId: uuid("sla_policy_id"),
    firstResponseDueAt: timestamp("first_response_due_at", { withTimezone: true }),
    resolutionDueAt: timestamp("resolution_due_at", { withTimezone: true }),
    // The 75% warning points, in business time. Stored with the due dates so the
    // sweep and the "breaching soon" filter are plain indexed comparisons.
    firstResponseWarnAt: timestamp("first_response_warn_at", { withTimezone: true }),
    resolutionWarnAt: timestamp("resolution_warn_at", { withTimezone: true }),
    slaPausedAt: timestamp("sla_paused_at", { withTimezone: true }),
    slaPausedSeconds: integer("sla_paused_seconds").notNull().default(0),
    firstResponseBreached: boolean("first_response_breached").notNull().default(false),
    resolutionBreached: boolean("resolution_breached").notNull().default(false),

    // Values for custom ticket fields, keyed by field_definitions.key.
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),

    // How the ticket came to exist (email, agent, runbook, intake form...).
    createdVia: text("created_via", { enum: TICKET_ORIGINS }).notNull().default("email"),
    // Confidential tickets (an urgent offboarding, say) are seen only by
    // admins, the assignee and people added to the ticket. lib/auth/ticket-access.ts
    confidential: boolean("confidential").notNull().default(false),

    // HR Runbooks. The runbook ticket and each of its task tickets carry
    // runbook_id (runbooks.ticket_id is the runbook ticket). A task has its
    // own due time instead of an SLA, and stays blocked until the tasks it
    // depends on are done.
    runbookId: uuid("runbook_id"),
    taskKey: text("task_key"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    blocked: boolean("blocked").notNull().default(false),

    // Merge (v1.3). A merged ticket is closed and points at the ticket it was
    // merged into; there is no separate "merged" status. The pointer always
    // leads to a ticket that is not merged itself (merges flatten chains).
    mergedIntoId: uuid("merged_into_id").references((): AnyPgColumn => tickets.id),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    // Full-text search over the subject and summary, used to find likely
    // duplicates with built-in Postgres only (no extensions).
    search: tsvector("search").generatedAlwaysAs(
      (): SQL =>
        sql`setweight(to_tsvector('english', coalesce(${tickets.subject}, '')), 'A') || setweight(to_tsvector('english', coalesce(${tickets.summary}, '')), 'B')`,
    ),
    ...timestamps(),
  },
  (t) => [
    check("tickets_status_check", sql`${t.status} in ('new', 'open', 'pending', 'resolved', 'closed')`),
    check("tickets_priority_check", sql`${t.priority} in ('low', 'normal', 'high', 'urgent')`),
    index("tickets_status_idx").on(t.status),
    index("tickets_assignee_idx").on(t.assigneeId),
    index("tickets_team_idx").on(t.teamId),
    index("tickets_requester_idx").on(t.requesterId),
    index("tickets_created_at_idx").on(t.createdAt),
    index("tickets_first_response_due_idx").on(t.firstResponseDueAt),
    index("tickets_resolution_due_idx").on(t.resolutionDueAt),
    // Reports filter on when tickets were resolved and first answered.
    index("tickets_resolved_at_idx").on(t.resolvedAt),
    index("tickets_first_response_at_idx").on(t.firstResponseAt),
    // GIN indexes make filtering on any custom field or tag fast (Rule 7).
    index("tickets_custom_gin_idx").using("gin", t.custom),
    index("tickets_tags_gin_idx").using("gin", t.tags),
    index("tickets_runbook_idx").on(t.runbookId),
    index("tickets_due_at_idx").on(t.dueAt).where(sql`${t.dueAt} is not null`),
    index("tickets_merged_into_idx").on(t.mergedIntoId).where(sql`${t.mergedIntoId} is not null`),
    index("tickets_search_gin_idx").using("gin", t.search),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    channel: text("channel", { enum: CHANNELS }).notNull().default("email"),
    direction: text("direction", { enum: MESSAGE_DIRECTIONS }).notNull(),
    visibility: text("visibility", { enum: MESSAGE_VISIBILITIES }).notNull().default("public"),
    authorType: text("author_type", { enum: MESSAGE_AUTHOR_TYPES }).notNull(),
    authorId: uuid("author_id").references(() => users.id),
    fromAddress: text("from_address"),
    to: jsonb("to").$type<Recipient[]>().notNull().default([]),
    cc: jsonb("cc").$type<Recipient[]>().notNull().default([]),
    bodyText: text("body_text").notNull().default(""),
    // Already sanitized. Raw inbound HTML is never stored here (Rule 9).
    bodyHtmlSanitized: text("body_html_sanitized"),
    // Email Message-ID. Unique so the same email is never stored twice.
    emailMessageId: text("email_message_id").unique(),
    inReplyTo: text("in_reply_to"),
    // Key of the raw .eml in blob storage; null when no blob store is configured.
    rawBlobKey: text("raw_blob_key"),
    // Channel-specific conversation key (Teams conversation id in v1.5).
    threadKey: text("thread_key"),
    ...timestamps(),
  },
  (t) => [
    index("messages_ticket_id_idx").on(t.ticketId, t.createdAt),
    // The reply counts in reporting.tickets (agent and AI public replies).
    index("messages_ticket_reply_idx").on(t.ticketId, t.direction, t.visibility, t.authorType),
  ],
);

// Files on a message: email attachments, and images shown inside the message
// body ("inline", referenced by cid: in email HTML). An agent's upload exists
// before its reply is sent, so message_id stays empty until then; the sweep
// removes uploads that were never sent.
export const attachments = pgTable(
  "attachments",
  {
    id: id(),
    messageId: uuid("message_id").references(() => messages.id, { onDelete: "cascade" }),
    ticketId: uuid("ticket_id").references(() => tickets.id, { onDelete: "cascade" }),
    // Who uploaded it; null for files that arrived by email.
    uploadedBy: uuid("uploaded_by").references(() => users.id),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    blobKey: text("blob_key").notNull(),
    // The Content-ID an email uses to place this image in its HTML (cid:...).
    contentId: text("content_id"),
    inline: boolean("inline").notNull().default(false),
    // When the file was confirmed in storage. A direct browser upload creates
    // its row first and sets this only once the file has arrived; until then
    // the row can't be attached to a reply.
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).defaultNow(),
    ...timestamps(),
  },
  (t) => [
    index("attachments_message_id_idx").on(t.messageId),
    index("attachments_ticket_id_idx").on(t.ticketId),
    // Finds uploads that were never sent, for clean-up.
    index("attachments_unsent_idx").on(t.createdAt).where(sql`${t.messageId} is null`),
  ],
);

// Append-only. Never update or delete rows; write a new event instead.
export const ticketEvents = pgTable(
  "ticket_events",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    type: text("type", { enum: TICKET_EVENT_TYPES }).notNull(),
    actorType: text("actor_type", { enum: EVENT_ACTOR_TYPES }).notNull(),
    actorId: text("actor_id"),
    // Which field changed (built-in name or custom field key), if any.
    field: text("field"),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [
    index("ticket_events_ticket_id_idx").on(t.ticketId, t.createdAt),
    index("ticket_events_type_idx").on(t.type, t.createdAt),
  ],
);

// People added to a ticket outside its team (or @mentioned in a note). They
// can see and work the ticket even when it isn't in one of their teams.
export const ticketCollaborators = pgTable(
  "ticket_collaborators",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.ticketId, t.userId] }), index("ticket_collaborators_user_idx").on(t.userId)],
);

// Typed relationships between two tickets. Never hard-deleted: unlinking sets
// removed_at and writes a link_removed event. parent_of links a runbook to
// its tasks; merge, split and clone (v1.3) add their own types.
export const ticketLinks = pgTable(
  "ticket_links",
  {
    id: id(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    targetId: uuid("target_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    type: text("type", { enum: TICKET_LINK_TYPES }).notNull(),
    createdByType: text("created_by_type", { enum: EVENT_ACTOR_TYPES }).notNull(),
    createdBy: text("created_by"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: text("removed_by"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [
    check("ticket_links_not_self", sql`${t.sourceId} <> ${t.targetId}`),
    uniqueIndex("ticket_links_active_uidx").on(t.sourceId, t.targetId, t.type).where(sql`${t.removedAt} is null`),
    index("ticket_links_target_idx").on(t.targetId, t.type),
  ],
);

// Extra people who get public replies on a ticket, beyond the requester and
// the latest inbound To/Cc. A merge adds the merged ticket's requester here so
// they keep hearing back; agents can add and remove people too. Never
// hard-deleted: removing sets removed_at (recipient_removed event).
export const ticketRecipients = pgTable(
  "ticket_recipients",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    // Normalized with normalizeAddress.
    address: text("address").notNull(),
    name: text("name"),
    reason: text("reason", { enum: TICKET_RECIPIENT_REASONS }).notNull(),
    addedByType: text("added_by_type", { enum: EVENT_ACTOR_TYPES }),
    addedBy: text("added_by"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.ticketId, t.address] })],
);

// Who has a ticket open right now, and whether they are writing on it, so
// two agents don't answer the same requester at once. Each open ticket tab
// refreshes its row every few seconds; a row older than 30 seconds (by the
// database clock) no longer counts. Not a ticket change, so no ticket_events
// row (Rule 6) and never in reports: old rows are simply deleted.
export const ticketPresence = pgTable(
  "ticket_presence",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    state: text("state", { enum: PRESENCE_STATES }).notNull().default("viewing"),
    // When they started doing what `state` says (the popover's "for 2 min").
    stateSince: timestamp("state_since", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.ticketId, t.userId] }), index("ticket_presence_last_seen_idx").on(t.lastSeenAt)],
);
