// Saved reports and dashboards.
//
// Anyone on the team (agent or admin) can save private reports and
// dashboards; only admins can share them with everyone, and an agent can copy
// a shared one to make a private version. "Private" means only its creator
// sees it, admins included, the same rule as saved ticket views. Something
// you can't see answers NotFound rather than Forbidden, so its existence
// doesn't leak.
//
// Who may do what is decided in lib/auth/can.ts:
// - reports.read: open shared items
// - reports.private.manage: make, change and delete your own private items
// - reports.shared.manage: share, unshare, change and delete shared items (admins)
//
// Changes to shared items are written to the admin audit log.

import { and, asc, eq, gt, inArray, max, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan, can } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import { dashboardTiles, dashboards, savedReports, users } from "@/lib/db/schema";
import { DASHBOARD_TILE_SIZES, ITEM_VISIBILITIES } from "@/lib/db/schema/enums";
import { Conflict, Forbidden, NotFound } from "@/lib/errors";
import { RANGE_PRESETS, ReportDefinition, type RangePresetValue } from "@/lib/reports/definition";
import { writeAdminEvent } from "@/lib/settings";
import { runReport, type RunReportResult } from "./reports";
import { parseInput } from "./shared";

type Visibility = (typeof ITEM_VISIBILITIES)[number];
type Owned = { createdBy: string; visibility: Visibility };

// ---------------------------------------------------------------------------
// Permissions (the rules themselves are in can.ts)
// ---------------------------------------------------------------------------

/** Shared items are for the whole team; a private one only for its creator. */
function canView(actor: Actor, item: Owned): boolean {
  return item.visibility === "shared"
    ? can(actor, "reports.read")
    : can(actor, "reports.private.manage", { createdBy: item.createdBy, visibility: "private" });
}

function canEdit(actor: Actor, item: Owned): boolean {
  return item.visibility === "shared"
    ? can(actor, "reports.shared.manage")
    : can(actor, "reports.private.manage", { createdBy: item.createdBy, visibility: "private" });
}

function assertEdit(actor: Actor, item: Owned) {
  if (!canEdit(actor, item)) {
    throw new Forbidden(item.visibility === "shared" ? "Only admins can change shared items. Make a copy to change your own version." : "You can't change this");
  }
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const Id = z.object({ id: z.string().uuid() });
const Name = z.string().trim().min(1, "Give it a name").max(120, "Keep the name under 120 characters");
const Description = z.string().trim().max(500, "Keep the description under 500 characters").nullish();

/** Lists are paged by cursor, like every list in the app. */
export const ListItemsInput = z.object({
  /** "mine": your private items. "shared": what the team sees. */
  scope: z.enum(["mine", "shared"]),
  cursor: z.string().max(400).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

export const CreateReportInput = z.object({
  name: Name,
  description: Description,
  definition: ReportDefinition,
  /** Share with everyone straight away (admins only). */
  shared: z.boolean().default(false),
});
export const UpdateReportInput = Id.extend({ name: Name.optional(), description: Description, definition: ReportDefinition.optional() });
export const SetVisibilityInput = Id.extend({ visibility: z.enum(ITEM_VISIBILITIES) });
export const CopyInput = Id.extend({ name: Name.optional() });
const PresetValues = RANGE_PRESETS.map((p) => p.value) as [RangePresetValue, ...RangePresetValue[]];
export const RunSavedReportInput = Id.extend({
  /** A dashboard's date range, used instead of the report's own. */
  rangePreset: z.enum(PresetValues).optional(),
});

export const CreateDashboardInput = z.object({
  name: Name,
  description: Description,
  /** One date range for every tile; leave empty to let each report keep its own. */
  range: z.enum(PresetValues).nullish(),
  shared: z.boolean().default(false),
});
export const UpdateDashboardInput = Id.extend({ name: Name.optional(), description: Description, range: z.enum(PresetValues).nullish() });
export const AddTileInput = z.object({
  dashboardId: z.string().uuid(),
  reportId: z.string().uuid(),
  size: z.enum(DASHBOARD_TILE_SIZES).default("half"),
});
export const UpdateTileInput = Id.extend({
  size: z.enum(DASHBOARD_TILE_SIZES).optional(),
  /** Swap places with the tile before or after this one. */
  move: z.enum(["up", "down"]).optional(),
});

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type SavedReportDto = {
  id: string;
  name: string;
  description: string | null;
  visibility: Visibility;
  definition: ReportDefinition;
  createdBy: { id: string; name: string };
  copiedFromId: string | null;
  createdAt: string;
  updatedAt: string;
  /** What the person asking may do with it (for showing the right buttons). */
  canEdit: boolean;
  canShare: boolean;
};

export type DashboardTileDto = {
  id: string;
  size: (typeof DASHBOARD_TILE_SIZES)[number];
  position: number;
  /** Null when the report is private to someone else (for example it was unshared after it was pinned). */
  report: SavedReportDto | null;
};

export type DashboardDto = {
  id: string;
  name: string;
  description: string | null;
  visibility: Visibility;
  range: RangePresetValue | null;
  createdBy: { id: string; name: string };
  copiedFromId: string | null;
  createdAt: string;
  updatedAt: string;
  tileCount: number;
  canEdit: boolean;
  canShare: boolean;
};

export type Page<T> = { items: T[]; nextCursor: string | null };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Cursors are opaque to callers: the last item's sort key, base64-encoded. */
const encodeCursor = (name: string, id: string) => Buffer.from(JSON.stringify([name.toLowerCase(), id])).toString("base64url");
function decodeCursor(cursor: string | undefined): [string, string] | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return Array.isArray(parsed) && parsed.length === 2 ? [String(parsed[0]), String(parsed[1])] : null;
  } catch {
    return null;
  }
}

const iso = (d: Date) => d.toISOString();

type ReportRow = typeof savedReports.$inferSelect & { creatorName: string };

function reportDto(actor: Actor, row: ReportRow): SavedReportDto {
  // Definitions are validated on the way in; parsing again fills defaults
  // added since the report was saved.
  const parsed = ReportDefinition.safeParse(row.definition);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    visibility: row.visibility,
    definition: parsed.success ? parsed.data : (row.definition as ReportDefinition),
    createdBy: { id: row.createdBy, name: row.creatorName },
    copiedFromId: row.copiedFromId,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    canEdit: canEdit(actor, row),
    canShare: can(actor, "reports.shared.manage"),
  };
}

const reportColumns = {
  id: savedReports.id,
  createdBy: savedReports.createdBy,
  name: savedReports.name,
  description: savedReports.description,
  visibility: savedReports.visibility,
  definition: savedReports.definition,
  copiedFromId: savedReports.copiedFromId,
  createdAt: savedReports.createdAt,
  updatedAt: savedReports.updatedAt,
  creatorName: users.name,
};

async function loadReport(db: Db, actor: Actor, id: string): Promise<ReportRow> {
  const [row] = await db.select(reportColumns).from(savedReports).innerJoin(users, eq(users.id, savedReports.createdBy)).where(eq(savedReports.id, id)).limit(1);
  if (!row || !canView(actor, row)) throw new NotFound("There's no saved report with this id");
  return row;
}

/** The "only my private items" or "every shared item" condition for a list. */
function scopeCondition(actor: Actor, scope: "mine" | "shared", table: typeof savedReports | typeof dashboards) {
  if (scope === "shared") return eq(table.visibility, "shared");
  // Your own private items; nobody else's, admins included.
  return and(eq(table.visibility, "private"), actor.id ? eq(table.createdBy, actor.id) : sql`false`);
}

function afterCursor(cursor: [string, string] | null, table: typeof savedReports | typeof dashboards) {
  if (!cursor) return undefined;
  const lower = sql`lower(${table.name})`;
  return or(gt(lower, cursor[0]), and(eq(lower, cursor[0]), gt(table.id, cursor[1])));
}

// ---------------------------------------------------------------------------
// Saved reports
// ---------------------------------------------------------------------------

export async function listReports(actor: Actor, input: z.input<typeof ListItemsInput>): Promise<Page<SavedReportDto>> {
  assertCan(actor, "reports.read");
  const { scope, cursor, limit } = parseInput(ListItemsInput, input);
  const rows = await getDb()
    .select(reportColumns)
    .from(savedReports)
    .innerJoin(users, eq(users.id, savedReports.createdBy))
    .where(and(scopeCondition(actor, scope, savedReports), afterCursor(decodeCursor(cursor), savedReports)))
    .orderBy(sql`lower(${savedReports.name})`, asc(savedReports.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit).map((r) => reportDto(actor, r));
  const last = rows.length > limit ? rows[limit - 1] : null;
  return { items, nextCursor: last ? encodeCursor(last.name, last.id) : null };
}

export async function getReport(actor: Actor, input: z.input<typeof Id>): Promise<SavedReportDto> {
  assertCan(actor, "reports.read");
  const { id } = parseInput(Id, input);
  return reportDto(actor, await loadReport(getDb(), actor, id));
}

export async function createReport(actor: Actor, input: z.input<typeof CreateReportInput>): Promise<SavedReportDto> {
  const data = parseInput(CreateReportInput, input);
  assertCan(actor, data.shared ? "reports.shared.manage" : "reports.private.manage");
  if (!actor.id) throw new Forbidden("Only a person can save reports");
  // Check the report actually runs (unknown fields, too many points) before saving it.
  await runReport(actor, data.definition);
  const db = getDb();
  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(savedReports)
      .values({ createdBy: actor.id!, name: data.name, description: data.description ?? null, visibility: data.shared ? "shared" : "private", definition: data.definition })
      .returning({ id: savedReports.id });
    if (data.shared) await writeAdminEvent(tx, actor, { type: "report_created", entity: "report", entityId: row.id, newValue: { name: data.name, visibility: "shared" } });
    return row.id;
  });
  return getReport(actor, { id });
}

export async function updateReport(actor: Actor, input: z.input<typeof UpdateReportInput>): Promise<SavedReportDto> {
  assertCan(actor, "reports.read");
  const data = parseInput(UpdateReportInput, input);
  const db = getDb();
  const row = await loadReport(db, actor, data.id);
  assertEdit(actor, row);
  if (data.definition) await runReport(actor, data.definition);
  const patch = {
    ...(data.name !== undefined && { name: data.name }),
    ...(data.description !== undefined && { description: data.description ?? null }),
    ...(data.definition !== undefined && { definition: data.definition }),
  };
  await db.transaction(async (tx) => {
    await tx.update(savedReports).set(patch).where(eq(savedReports.id, row.id));
    if (row.visibility === "shared") {
      await writeAdminEvent(tx, actor, { type: "report_updated", entity: "report", entityId: row.id, oldValue: { name: row.name }, newValue: { name: data.name ?? row.name, changed: Object.keys(patch) } });
    }
  });
  return getReport(actor, { id: row.id });
}

export async function deleteReport(actor: Actor, input: z.input<typeof Id>): Promise<void> {
  assertCan(actor, "reports.read");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const row = await loadReport(db, actor, id);
  assertEdit(actor, row);
  await db.transaction(async (tx) => {
    // Its dashboard tiles go with it (foreign key cascade).
    await tx.delete(savedReports).where(eq(savedReports.id, id));
    if (row.visibility === "shared") await writeAdminEvent(tx, actor, { type: "report_deleted", entity: "report", entityId: id, oldValue: { name: row.name } });
  });
}

/** Share a report with everyone, or make it private to its creator again (admins only). */
export async function setReportVisibility(actor: Actor, input: z.input<typeof SetVisibilityInput>): Promise<SavedReportDto> {
  assertCan(actor, "reports.shared.manage");
  const { id, visibility } = parseInput(SetVisibilityInput, input);
  const db = getDb();
  const row = await loadReport(db, actor, id);
  if (row.visibility === visibility) return reportDto(actor, row);
  await db.transaction(async (tx) => {
    await tx.update(savedReports).set({ visibility }).where(eq(savedReports.id, id));
    await writeAdminEvent(tx, actor, {
      type: visibility === "shared" ? "report_shared" : "report_unshared",
      entity: "report",
      entityId: id,
      oldValue: { visibility: row.visibility },
      newValue: { visibility },
      meta: { name: row.name },
    });
  });
  return getReport(actor, { id });
}

/** A private copy of any report you can see, to change as you like. */
export async function copyReport(actor: Actor, input: z.input<typeof CopyInput>): Promise<SavedReportDto> {
  assertCan(actor, "reports.private.manage");
  const { id, name } = parseInput(CopyInput, input);
  if (!actor.id) throw new Forbidden("Only a person can save reports");
  const db = getDb();
  const source = await loadReport(db, actor, id);
  const [row] = await db
    .insert(savedReports)
    .values({
      createdBy: actor.id,
      name: name ?? copyName(source.name),
      description: source.description,
      visibility: "private",
      definition: source.definition,
      copiedFromId: source.id,
    })
    .returning({ id: savedReports.id });
  return getReport(actor, { id: row.id });
}

const copyName = (name: string) => (`${name} (copy)`.length <= 120 ? `${name} (copy)` : `${name.slice(0, 113)} (copy)`);

/** A saved report and its numbers, optionally over a dashboard's date range. */
export async function runSavedReport(actor: Actor, input: z.input<typeof RunSavedReportInput>): Promise<{ report: SavedReportDto; result: RunReportResult }> {
  assertCan(actor, "reports.read");
  const { id, rangePreset } = parseInput(RunSavedReportInput, input);
  const report = reportDto(actor, await loadReport(getDb(), actor, id));
  const definition = rangePreset ? { ...report.definition, range: { preset: rangePreset } } : report.definition;
  return { report, result: await runReport(actor, definition) };
}

// ---------------------------------------------------------------------------
// Dashboards
// ---------------------------------------------------------------------------

type DashboardRow = typeof dashboards.$inferSelect & { creatorName: string };

const dashboardColumns = {
  id: dashboards.id,
  createdBy: dashboards.createdBy,
  name: dashboards.name,
  description: dashboards.description,
  visibility: dashboards.visibility,
  range: dashboards.range,
  position: dashboards.position,
  copiedFromId: dashboards.copiedFromId,
  createdAt: dashboards.createdAt,
  updatedAt: dashboards.updatedAt,
  creatorName: users.name,
};

function dashboardDto(actor: Actor, row: DashboardRow, tileCount: number): DashboardDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    visibility: row.visibility,
    range: (PresetValues as string[]).includes(row.range ?? "") ? (row.range as RangePresetValue) : null,
    createdBy: { id: row.createdBy, name: row.creatorName },
    copiedFromId: row.copiedFromId,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    tileCount,
    canEdit: canEdit(actor, row),
    canShare: can(actor, "reports.shared.manage"),
  };
}

async function loadDashboard(db: Db, actor: Actor, id: string): Promise<DashboardRow> {
  const [row] = await db.select(dashboardColumns).from(dashboards).innerJoin(users, eq(users.id, dashboards.createdBy)).where(eq(dashboards.id, id)).limit(1);
  if (!row || !canView(actor, row)) throw new NotFound("There's no dashboard with this id");
  return row;
}

async function tileCounts(db: Db, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: dashboardTiles.dashboardId, n: sql<number>`count(*)::int` })
    .from(dashboardTiles)
    .where(inArray(dashboardTiles.dashboardId, ids))
    .groupBy(dashboardTiles.dashboardId);
  return new Map(rows.map((r) => [r.id, Number(r.n)]));
}

export async function listDashboards(actor: Actor, input: z.input<typeof ListItemsInput>): Promise<Page<DashboardDto>> {
  assertCan(actor, "reports.read");
  const { scope, cursor, limit } = parseInput(ListItemsInput, input);
  const db = getDb();
  const rows = await db
    .select(dashboardColumns)
    .from(dashboards)
    .innerJoin(users, eq(users.id, dashboards.createdBy))
    .where(and(scopeCondition(actor, scope, dashboards), afterCursor(decodeCursor(cursor), dashboards)))
    .orderBy(sql`lower(${dashboards.name})`, asc(dashboards.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const counts = await tileCounts(db, page.map((r) => r.id));
  const last = rows.length > limit ? rows[limit - 1] : null;
  return { items: page.map((r) => dashboardDto(actor, r, counts.get(r.id) ?? 0)), nextCursor: last ? encodeCursor(last.name, last.id) : null };
}

/** A dashboard with its tiles in order. */
export async function getDashboard(actor: Actor, input: z.input<typeof Id>): Promise<DashboardDto & { tiles: DashboardTileDto[] }> {
  assertCan(actor, "reports.read");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const row = await loadDashboard(db, actor, id);
  const tiles = await db
    .select({ tile: dashboardTiles, report: reportColumns })
    .from(dashboardTiles)
    .innerJoin(savedReports, eq(savedReports.id, dashboardTiles.reportId))
    .innerJoin(users, eq(users.id, savedReports.createdBy))
    .where(eq(dashboardTiles.dashboardId, id))
    .orderBy(asc(dashboardTiles.position), asc(dashboardTiles.createdAt));
  return {
    ...dashboardDto(actor, row, tiles.length),
    tiles: tiles.map(({ tile, report }) => ({
      id: tile.id,
      size: tile.size,
      position: tile.position,
      report: canView(actor, report) ? reportDto(actor, report) : null,
    })),
  };
}

export async function createDashboard(actor: Actor, input: z.input<typeof CreateDashboardInput>): Promise<DashboardDto> {
  const data = parseInput(CreateDashboardInput, input);
  assertCan(actor, data.shared ? "reports.shared.manage" : "reports.private.manage");
  if (!actor.id) throw new Forbidden("Only a person can make dashboards");
  const db = getDb();
  const id = await db.transaction(async (tx) => {
    // New shared dashboards go to the end of the team's list.
    const [{ last }] = await tx.select({ last: max(dashboards.position) }).from(dashboards);
    const [row] = await tx
      .insert(dashboards)
      .values({
        createdBy: actor.id!,
        name: data.name,
        description: data.description ?? null,
        range: data.range ?? null,
        visibility: data.shared ? "shared" : "private",
        position: (last ?? 0) + 1,
      })
      .returning({ id: dashboards.id });
    if (data.shared) await writeAdminEvent(tx, actor, { type: "dashboard_created", entity: "dashboard", entityId: row.id, newValue: { name: data.name, visibility: "shared" } });
    return row.id;
  });
  return getDashboard(actor, { id });
}

export async function updateDashboard(actor: Actor, input: z.input<typeof UpdateDashboardInput>): Promise<DashboardDto> {
  assertCan(actor, "reports.read");
  const data = parseInput(UpdateDashboardInput, input);
  const db = getDb();
  const row = await loadDashboard(db, actor, data.id);
  assertEdit(actor, row);
  const patch = {
    ...(data.name !== undefined && { name: data.name }),
    ...(data.description !== undefined && { description: data.description ?? null }),
    ...(data.range !== undefined && { range: data.range ?? null }),
  };
  await db.transaction(async (tx) => {
    await tx.update(dashboards).set(patch).where(eq(dashboards.id, row.id));
    if (row.visibility === "shared") {
      await writeAdminEvent(tx, actor, { type: "dashboard_updated", entity: "dashboard", entityId: row.id, oldValue: { name: row.name }, newValue: { name: data.name ?? row.name, changed: Object.keys(patch) } });
    }
  });
  return getDashboard(actor, { id: row.id });
}

export async function deleteDashboard(actor: Actor, input: z.input<typeof Id>): Promise<void> {
  assertCan(actor, "reports.read");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const row = await loadDashboard(db, actor, id);
  assertEdit(actor, row);
  await db.transaction(async (tx) => {
    await tx.delete(dashboards).where(eq(dashboards.id, id));
    if (row.visibility === "shared") await writeAdminEvent(tx, actor, { type: "dashboard_deleted", entity: "dashboard", entityId: id, oldValue: { name: row.name } });
  });
}

/**
 * Share a dashboard with everyone, or make it private again (admins only).
 * A shared dashboard can only show shared reports, or the team would see a
 * report that's private to someone.
 */
export async function setDashboardVisibility(actor: Actor, input: z.input<typeof SetVisibilityInput>): Promise<DashboardDto> {
  assertCan(actor, "reports.shared.manage");
  const { id, visibility } = parseInput(SetVisibilityInput, input);
  const db = getDb();
  const row = await loadDashboard(db, actor, id);
  if (row.visibility === visibility) return getDashboard(actor, { id });
  if (visibility === "shared") {
    const privateTiles = await db
      .select({ name: savedReports.name })
      .from(dashboardTiles)
      .innerJoin(savedReports, eq(savedReports.id, dashboardTiles.reportId))
      .where(and(eq(dashboardTiles.dashboardId, id), eq(savedReports.visibility, "private")));
    if (privateTiles.length) {
      throw new Conflict(`Share these reports first, or take them off the dashboard: ${privateTiles.map((t) => t.name).join(", ")}`);
    }
  }
  await db.transaction(async (tx) => {
    await tx.update(dashboards).set({ visibility }).where(eq(dashboards.id, id));
    await writeAdminEvent(tx, actor, {
      type: visibility === "shared" ? "dashboard_shared" : "dashboard_unshared",
      entity: "dashboard",
      entityId: id,
      oldValue: { visibility: row.visibility },
      newValue: { visibility },
      meta: { name: row.name },
    });
  });
  return getDashboard(actor, { id });
}

/** A private copy of a dashboard, pinning the same reports. */
export async function copyDashboard(actor: Actor, input: z.input<typeof CopyInput>): Promise<DashboardDto> {
  assertCan(actor, "reports.private.manage");
  const { id, name } = parseInput(CopyInput, input);
  if (!actor.id) throw new Forbidden("Only a person can make dashboards");
  const db = getDb();
  const source = await getDashboard(actor, { id });
  const newId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(dashboards)
      .values({ createdBy: actor.id!, name: name ?? copyName(source.name), description: source.description, range: source.range, visibility: "private", copiedFromId: source.id })
      .returning({ id: dashboards.id });
    // Only the reports this person can see come along.
    const tiles = source.tiles.filter((t) => t.report);
    if (tiles.length) {
      await tx.insert(dashboardTiles).values(tiles.map((t, i) => ({ dashboardId: row.id, reportId: t.report!.id, size: t.size, position: i })));
    }
    return row.id;
  });
  return getDashboard(actor, { id: newId });
}

/** Pins a saved report to a dashboard, at the end. */
export async function addTile(actor: Actor, input: z.input<typeof AddTileInput>): Promise<DashboardDto & { tiles: DashboardTileDto[] }> {
  assertCan(actor, "reports.read");
  const data = parseInput(AddTileInput, input);
  const db = getDb();
  const dashboard = await loadDashboard(db, actor, data.dashboardId);
  assertEdit(actor, dashboard);
  const report = await loadReport(db, actor, data.reportId);
  if (dashboard.visibility === "shared" && report.visibility !== "shared") {
    throw new Conflict("A shared dashboard can only show shared reports. Share the report first.");
  }
  const [{ last }] = await db.select({ last: max(dashboardTiles.position) }).from(dashboardTiles).where(eq(dashboardTiles.dashboardId, dashboard.id));
  const inserted = await db
    .insert(dashboardTiles)
    .values({ dashboardId: dashboard.id, reportId: report.id, size: data.size, position: (last ?? -1) + 1 })
    .onConflictDoNothing()
    .returning({ id: dashboardTiles.id });
  if (!inserted.length) throw new Conflict("That report is already on this dashboard");
  await touchShared(db, actor, dashboard, "tile_added", { report: report.name });
  return getDashboard(actor, { id: dashboard.id });
}

/** Resizes a tile, or moves it one place earlier or later. */
export async function updateTile(actor: Actor, input: z.input<typeof UpdateTileInput>): Promise<DashboardDto & { tiles: DashboardTileDto[] }> {
  assertCan(actor, "reports.read");
  const data = parseInput(UpdateTileInput, input);
  const db = getDb();
  const [tile] = await db.select().from(dashboardTiles).where(eq(dashboardTiles.id, data.id)).limit(1);
  if (!tile) throw new NotFound("There's no tile with this id");
  const dashboard = await loadDashboard(db, actor, tile.dashboardId);
  assertEdit(actor, dashboard);
  await db.transaction(async (tx) => {
    if (data.size) await tx.update(dashboardTiles).set({ size: data.size }).where(eq(dashboardTiles.id, tile.id));
    if (data.move) {
      // Renumber 0..n-1 in the current order, then swap with the neighbour.
      const order = await tx
        .select({ id: dashboardTiles.id })
        .from(dashboardTiles)
        .where(eq(dashboardTiles.dashboardId, dashboard.id))
        .orderBy(asc(dashboardTiles.position), asc(dashboardTiles.createdAt));
      const ids = order.map((o) => o.id);
      const at = ids.indexOf(tile.id);
      const to = data.move === "up" ? at - 1 : at + 1;
      if (to >= 0 && to < ids.length) [ids[at], ids[to]] = [ids[to], ids[at]];
      for (const [position, id] of ids.entries()) await tx.update(dashboardTiles).set({ position }).where(eq(dashboardTiles.id, id));
    }
  });
  await touchShared(db, actor, dashboard, "tile_changed", { tile: tile.id, ...(data.size && { size: data.size }), ...(data.move && { move: data.move }) });
  return getDashboard(actor, { id: dashboard.id });
}

export async function removeTile(actor: Actor, input: z.input<typeof Id>): Promise<DashboardDto & { tiles: DashboardTileDto[] }> {
  assertCan(actor, "reports.read");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const [tile] = await db.select().from(dashboardTiles).where(eq(dashboardTiles.id, id)).limit(1);
  if (!tile) throw new NotFound("There's no tile with this id");
  const dashboard = await loadDashboard(db, actor, tile.dashboardId);
  assertEdit(actor, dashboard);
  await db.delete(dashboardTiles).where(eq(dashboardTiles.id, id));
  await touchShared(db, actor, dashboard, "tile_removed", { tile: id });
  return getDashboard(actor, { id: dashboard.id });
}

/** Records a change to a shared dashboard's layout in the admin audit log. */
async function touchShared(db: Db, actor: Actor, dashboard: DashboardRow, type: string, meta: Record<string, unknown>) {
  await db.update(dashboards).set({ updatedAt: new Date() }).where(eq(dashboards.id, dashboard.id));
  if (dashboard.visibility === "shared") await writeAdminEvent(db, actor, { type: `dashboard_${type}`, entity: "dashboard", entityId: dashboard.id, meta: { name: dashboard.name, ...meta } });
}

/** Dashboards this person can pin a report to: their own private ones, plus shared ones for admins. */
export async function listPinTargets(actor: Actor): Promise<{ id: string; name: string; visibility: Visibility }[]> {
  assertCan(actor, "reports.read");
  const db = getDb();
  const mine = actor.id ? and(eq(dashboards.visibility, "private"), eq(dashboards.createdBy, actor.id)) : sql`false`;
  const where = can(actor, "reports.shared.manage") ? or(mine, eq(dashboards.visibility, "shared")) : mine;
  return db.select({ id: dashboards.id, name: dashboards.name, visibility: dashboards.visibility }).from(dashboards).where(where).orderBy(sql`lower(${dashboards.name})`);
}
