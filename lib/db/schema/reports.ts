// Saved reports, dashboards, TV wallboards and saved ticket views.
//
// Reports and dashboards are private to whoever made them unless an admin
// shares them with everyone. "Private" means hidden from admins too, the same
// rule as saved ticket views. Permissions live in lib/auth/can.ts; these
// tables only record who made each item and who can see it.

import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { users } from "./auth";
import { DASHBOARD_TILE_SIZES, ITEM_VISIBILITIES } from "./enums";

// One saved report: what to measure, how to group it and how to draw it.
// `definition` is validated by the ReportDefinition zod schema in lib/reports
// and carries its own version number, so old reports can be read after the
// format changes.
export const savedReports = pgTable(
  "saved_reports",
  {
    id: id(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    name: text("name").notNull(),
    description: text("description"),
    visibility: text("visibility", { enum: ITEM_VISIBILITIES }).notNull().default("private"),
    definition: jsonb("definition").notNull(),
    // A private copy remembers which shared report it came from.
    copiedFromId: uuid("copied_from_id").references((): AnyPgColumn => savedReports.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    index("saved_reports_created_by_idx").on(t.createdBy),
    index("saved_reports_visibility_idx").on(t.visibility),
    check("saved_reports_visibility_check", sql`${t.visibility} in ('private', 'shared')`),
    check("saved_reports_name_length", sql`char_length(${t.name}) between 1 and 120`),
  ],
);

// A dashboard is an ordered grid of saved reports.
export const dashboards = pgTable(
  "dashboards",
  {
    id: id(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    name: text("name").notNull(),
    description: text("description"),
    visibility: text("visibility", { enum: ITEM_VISIBILITIES }).notNull().default("private"),
    // A date range for every tile at once; null lets each report keep its own.
    range: text("range"),
    // The team's order for shared dashboards.
    position: integer("position").notNull().default(0),
    copiedFromId: uuid("copied_from_id").references((): AnyPgColumn => dashboards.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    index("dashboards_created_by_idx").on(t.createdBy),
    index("dashboards_visibility_idx").on(t.visibility),
    check("dashboards_visibility_check", sql`${t.visibility} in ('private', 'shared')`),
    check("dashboards_name_length", sql`char_length(${t.name}) between 1 and 120`),
  ],
);

export const dashboardTiles = pgTable(
  "dashboard_tiles",
  {
    id: id(),
    dashboardId: uuid("dashboard_id").notNull().references(() => dashboards.id, { onDelete: "cascade" }),
    reportId: uuid("report_id").notNull().references(() => savedReports.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    size: text("size", { enum: DASHBOARD_TILE_SIZES }).notNull().default("half"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("dashboard_tiles_dashboard_report_uidx").on(t.dashboardId, t.reportId),
    index("dashboard_tiles_dashboard_position_idx").on(t.dashboardId, t.position),
    check("dashboard_tiles_size_check", sql`${t.size} in ('third', 'half', 'full')`),
  ],
);

// A read-only TV board reached by a secret link. Only a SHA-256 hash of the
// link's token is stored, so a database leak doesn't hand out working links;
// rotating or revoking the board turns the old link off at once. A board
// shows totals only, with filters fixed here rather than in the URL.
export const wallboards = pgTable(
  "wallboards",
  {
    id: id(),
    name: text("name").notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    tokenHash: text("token_hash").notNull().unique(),
    // The first characters of the token, so admins can tell links apart.
    tokenPrefix: text("token_prefix").notNull(),
    tiles: jsonb("tiles").notNull().default(sql`'[]'::jsonb`),
    filters: jsonb("filters").notNull().default(sql`'{}'::jsonb`),
    refreshSeconds: integer("refresh_seconds").notNull().default(60),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [check("wallboards_refresh_range", sql`${t.refreshSeconds} between 30 and 600`)],
);

// Saved ticket views ("My old tickets", "Urgent aged tickets"). Filters use
// the workflow condition format, so every field works the same in views,
// workflows and SLA policies (Rule 7). Dynamic values are stored as tokens
// ({ "$me": true }, { "$daysAgo": 30 }) and resolved for whoever is looking.
export const ticketViews = pgTable(
  "ticket_views",
  {
    id: id(),
    name: text("name").notNull(),
    visibility: text("visibility", { enum: ITEM_VISIBILITIES }).notNull().default("private"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    conditions: jsonb("conditions").notNull(),
    sort: jsonb("sort").notNull().default(sql`'{}'::jsonb`),
    // The team's order for shared views.
    position: integer("position").notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    index("ticket_views_created_by_idx").on(t.createdBy),
    index("ticket_views_visibility_idx").on(t.visibility),
    check("ticket_views_visibility_check", sql`${t.visibility} in ('private', 'shared')`),
    check("ticket_views_name_length", sql`char_length(${t.name}) between 1 and 120`),
  ],
);

// Each person's own order, hidden views and default view.
export const ticketViewPrefs = pgTable(
  "ticket_view_prefs",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    viewId: uuid("view_id").notNull().references(() => ticketViews.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    hidden: boolean("hidden").notNull().default(false),
    isDefault: boolean("is_default").notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.viewId] }),
    // One default view per person.
    uniqueIndex("ticket_view_prefs_one_default_uidx").on(t.userId).where(sql`${t.isDefault}`),
  ],
);
