// Tickets, their messages, attachments, and the append-only event history.
//
// Rule 6: every ticket change writes a ticket_events row. History can't be
// backfilled, so the timeline and reports depend on it from day 1.

import { sql } from "drizzle-orm";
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
  uuid,
} from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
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
  TICKET_PRIORITIES,
  TICKET_STATUSES,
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
  (t) => [index("messages_ticket_id_idx").on(t.ticketId, t.createdAt)],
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
