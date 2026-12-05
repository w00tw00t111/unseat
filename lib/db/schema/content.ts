// Knowledge base, AI runs, and proposed actions.

import { sql, type SQL } from "drizzle-orm";
import { boolean, customType, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { users } from "./auth";
import { tickets } from "./tickets";
import { ACTION_PROPOSERS, ACTION_STATUSES, ACTION_TYPES, AI_RUN_STATUSES } from "./enums";

// Postgres full-text search vector. Drizzle has no built-in type for it.
const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const kbArticles = pgTable(
  "kb_articles",
  {
    id: id(),
    title: text("title").notNull(),
    bodyMd: text("body_md").notNull().default(""),
    published: boolean("published").notNull().default(false),
    authorId: uuid("author_id").references(() => users.id),
    // Kept up to date by Postgres itself. Title words weigh more than body words.
    search: tsvector("search").generatedAlwaysAs(
      (): SQL =>
        sql`setweight(to_tsvector('english', coalesce(${kbArticles.title}, '')), 'A') || setweight(to_tsvector('english', coalesce(${kbArticles.bodyMd}, '')), 'B')`,
    ),
    ...timestamps(),
  },
  (t) => [index("kb_articles_search_idx").using("gin", t.search)],
);

// One row per AI pipeline step. Powers the "glass box" timeline and cost reports.
export const aiRuns = pgTable(
  "ai_runs",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    step: text("step").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    // A short description of what the model saw. Never the API key.
    inputSummary: text("input_summary"),
    output: jsonb("output"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    latencyMs: integer("latency_ms").notNull().default(0),
    status: text("status", { enum: AI_RUN_STATUSES }).notNull(),
    error: text("error"),
    ...timestamps(),
  },
  (t) => [index("ai_runs_ticket_id_idx").on(t.ticketId, t.createdAt)],
);

// Rule 8: privileged actions are proposed here, approved by a human, then run
// by fixed code. The AI can only propose.
export const actions = pgTable(
  "actions",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    type: text("type", { enum: ACTION_TYPES }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    proposedBy: text("proposed_by", { enum: ACTION_PROPOSERS }).notNull(),
    status: text("status", { enum: ACTION_STATUSES }).notNull().default("proposed"),
    approvedBy: uuid("approved_by").references(() => users.id),
    executedAt: timestamp("executed_at", { withTimezone: true }),
    result: jsonb("result"),
    ...timestamps(),
  },
  (t) => [index("actions_ticket_id_idx").on(t.ticketId), index("actions_status_idx").on(t.status)],
);
