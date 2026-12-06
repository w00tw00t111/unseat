// Settings, the admin audit log, custom field definitions, mailboxes and
// app-level rate limit counters.

import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { ADMIN_EVENT_ENTITIES, EVENT_ACTOR_TYPES, FIELD_ENTITIES, FIELD_TYPES } from "./enums";

// Rule 3: settings live in the database, not in NEXT_PUBLIC_* env vars, so one
// Docker image serves any install. Read and write them through lib/settings.
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  ...timestamps(),
});

// Append-only audit of admin changes. Secrets are never written here, only a
// "changed" marker.
export const adminEvents = pgTable(
  "admin_events",
  {
    id: id(),
    type: text("type").notNull(),
    actorType: text("actor_type", { enum: EVENT_ACTOR_TYPES }).notNull(),
    actorId: text("actor_id"),
    entity: text("entity", { enum: ADMIN_EVENT_ENTITIES }).notNull(),
    entityId: text("entity_id"),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [index("admin_events_created_at_idx").on(t.createdAt)],
);

// `parent` is set only on a dependent field's options: the value of the
// parent field's option this one sits under (Make "toyota" -> Model "corolla").
export type FieldOption = { value: string; label: string; parent?: string };

// Custom field definitions. Archive, never hard-delete: old tickets and
// reports still need to read archived fields.
export const fieldDefinitions = pgTable(
  "field_definitions",
  {
    id: id(),
    entity: text("entity", { enum: FIELD_ENTITIES }).notNull().default("ticket"),
    // Immutable slug generated from the label at creation; used in custom jsonb.
    key: text("key").notNull(),
    label: text("label").notNull(),
    // Shown in the UI as "Helps the AI fill this field".
    description: text("description"),
    type: text("type", { enum: FIELD_TYPES }).notNull(),
    options: jsonb("options").$type<FieldOption[]>().notNull().default([]),
    // Dependent dropdowns: the `key` of the parent dropdown field, set at
    // creation and never changed. At most three levels (enforced in the service).
    dependsOn: text("depends_on"),
    requiredForAgents: boolean("required_for_agents").notNull().default(false),
    requiredToResolve: boolean("required_to_resolve").notNull().default(false),
    visibleToRequester: boolean("visible_to_requester").notNull().default(false),
    editableByRequester: boolean("editable_by_requester").notNull().default(false),
    aiFillable: boolean("ai_fillable").notNull().default(false),
    // Personal data: hidden from the default reporting views (Power BI and
    // other BI tools) unless an admin shares personal data. Doesn't change
    // who sees the field in the app. New paragraph fields start true.
    sensitive: boolean("sensitive").notNull().default(false),
    position: integer("position").notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("field_definitions_entity_key_idx").on(t.entity, t.key),
    check("field_definitions_key_format", sql`${t.key} ~ '^[a-z][a-z0-9_]*$'`),
  ],
);

// AI prices per million tokens, one row per model, so the reporting views
// can price AI runs in SQL. Defaults live in code (DEFAULT_PRICES) and admin
// overrides in settings; the AI service and the sweep copy both here.
export const aiModelPrices = pgTable("ai_model_prices", {
  model: text("model").primaryKey(),
  inputPerMillion: numeric("input_per_million", { mode: "number" }).notNull(),
  outputPerMillion: numeric("output_per_million", { mode: "number" }).notNull(),
  ...timestamps(),
});

// Support addresses. One row today; the table exists for multiple mailboxes later.
export const mailboxes = pgTable("mailboxes", {
  id: id(),
  address: text("address").notNull().unique(),
  displayName: text("display_name"),
  isDefault: boolean("is_default").notNull().default(false),
  ...timestamps(),
});

// Postgres-backed counters (auto-ack per sender per hour, API keys later).
// In-memory counters don't work on serverless: each instance has its own.
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull().defaultNow(),
  ...timestamps(),
});
