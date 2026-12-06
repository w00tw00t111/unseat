// Saved ticket views: a named set of conditions ("My old tickets", "Urgent
// and unassigned") that lists the matching tickets, with a live count in the
// sidebar.
//
// Views use the same condition format as workflows and SLA policies
// (lib/workflows/conditions.ts), so "SLA is breaching soon" or "assignee is
// me" mean exactly the same thing everywhere. The conditions become one SQL
// where-clause (lib/workflows/conditions-sql.ts), so a view lists and counts
// tickets in the database, never one by one.
//
// Anyone on the team (agent or admin) can save private views; only admins
// make shared views the whole team sees. "Private" means only its creator
// sees it, admins included. A view you can't see answers NotFound rather
// than Forbidden, so its existence doesn't leak.
//
// Who may do what is decided in lib/auth/can.ts:
// - ticket.read: see shared views and use them (or any conditions) to list tickets
// - views.private.manage: make, change and delete your own private views
// - views.shared.manage: make, change, share, unshare, order and delete shared views (admins)
//
// Each person can also order, hide and pick a default among the views they
// see (ticket_view_prefs). Changes to shared views go to the admin audit log.

import { and, asc, eq, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan, can } from "@/lib/auth/can";
import { ticketAccessWhere } from "@/lib/auth/ticket-access";
import { getDb, type Db } from "@/lib/db/client";
import { tickets, ticketViewPrefs, ticketViews, users } from "@/lib/db/schema";
import { ITEM_VISIBILITIES } from "@/lib/db/schema/enums";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { writeAdminEvent } from "@/lib/settings";
import { ConditionsSchema, fieldsUsed, validateConditions, type Conditions, type EvaluationContext, type FieldCatalog } from "@/lib/workflows/conditions";
import { compileConditions } from "@/lib/workflows/conditions-sql";
import { taskTicketsDefault } from "./tickets-query";
import { parseInput } from "./shared";
import { teamIdsOfUser } from "./teams";
import { loadFieldCatalog } from "./workflows";

type Visibility = (typeof ITEM_VISIBILITIES)[number];
type ViewRow = typeof ticketViews.$inferSelect;

/** The most views one person sees in the list (their own plus shared). */
export const MAX_VISIBLE_VIEWS = 200;
/** Live counts are worked out for this many views at most, in list order. */
export const MAX_COUNTED_VIEWS = 25;

// ---------------------------------------------------------------------------
// Permissions (the rules themselves are in can.ts)
// ---------------------------------------------------------------------------

type Owned = { createdBy: string | null; visibility: Visibility };

/** Shared views are for the whole team; a private one only for its creator. */
function canView(actor: Actor, view: Owned): boolean {
  return view.visibility === "shared"
    ? can(actor, "ticket.read")
    : can(actor, "views.private.manage", { createdBy: view.createdBy, visibility: "private" });
}

function canEdit(actor: Actor, view: Owned): boolean {
  return view.visibility === "shared"
    ? can(actor, "views.shared.manage")
    : can(actor, "views.private.manage", { createdBy: view.createdBy, visibility: "private" });
}

function assertEdit(actor: Actor, view: Owned) {
  if (!canEdit(actor, view)) {
    throw new Forbidden(view.visibility === "shared" ? "Only admins can change shared views. Save it as your own view to change your copy." : "You can't change this view");
  }
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const Id = z.object({ id: z.string().uuid() });
const Name = z.string().trim().min(1, "Give the view a name").max(120, "Keep the name under 120 characters");

/**
 * How the view sorts its tickets. Empty means newest first (the inbox's own
 * order). Stored now; the list honours created_at newest-first today.
 */
export const ViewSort = z
  .strictObject({
    by: z.enum(["created_at", "updated_at"]),
    dir: z.enum(["desc", "asc"]),
  })
  .partial();
export type ViewSort = z.infer<typeof ViewSort>;

export const CreateViewInput = z.object({
  name: Name,
  conditions: ConditionsSchema,
  sort: ViewSort.default({}),
  /** Share with everyone straight away (admins only). */
  shared: z.boolean().default(false),
});
export const UpdateViewInput = Id.extend({ name: Name.optional(), conditions: ConditionsSchema.optional(), sort: ViewSort.optional() });
export const SetViewVisibilityInput = Id.extend({ visibility: z.enum(ITEM_VISIBILITIES) });
/** "Save as my view": a private copy of any view you can see. */
export const CopyViewInput = Id.extend({ name: Name.optional() });
export const ReorderViewsInput = z.object({
  /** View ids in the new order. */
  ids: z.array(z.string().uuid()).min(1).max(MAX_VISIBLE_VIEWS),
  /** "mine": your own sidebar order. "team": the default order of shared views (admins). */
  scope: z.enum(["mine", "team"]),
});
export const SetViewPrefsInput = z
  .object({
    viewId: z.string().uuid(),
    hidden: z.boolean().optional(),
    /** Open this view first. Setting it clears your previous default; false clears this one. */
    isDefault: z.boolean().optional(),
  })
  .refine((v) => v.hidden !== undefined || v.isDefault !== undefined, { message: "Nothing to change" });
/** What tickets.list passes: a saved view, or conditions straight from the filter bar. */
export const ViewFilterInput = z.union([z.strictObject({ viewId: z.string().uuid() }), z.strictObject({ conditions: ConditionsSchema })]);

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/** A field a view uses that was archived (or deleted): its conditions count as empty. */
export type ArchivedFieldUse = { field: string; label: string };

export type ViewDto = {
  id: string;
  name: string;
  visibility: Visibility;
  conditions: Conditions;
  sort: ViewSort;
  /** The team's order among shared views. */
  position: number;
  /** Null for built-in views and views whose creator was deleted. */
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  /** This person's own settings for the view. */
  hidden: boolean;
  isDefault: boolean;
  /** For the warning "Uses Device type, which was archived." */
  archivedFields: ArchivedFieldUse[];
  /** What the person asking may do with it (for showing the right buttons). */
  canEdit: boolean;
  canShare: boolean;
};

export type ViewCount = { viewId: string; count: number };

/** What tickets.list needs to narrow its query to a view. */
export type ViewFilter = { where: SQL; sort: ViewSort; archivedFields: ArchivedFieldUse[] };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const iso = (d: Date) => d.toISOString();

/** Built-in fields and live custom fields: archived fields count as empty in a view. */
function liveCatalog(catalog: FieldCatalog): FieldCatalog {
  return Object.fromEntries(Object.entries(catalog).filter(([, info]) => !info.archived));
}

/** Fields the conditions use that are archived or no longer exist. */
function archivedFieldsIn(conditions: Conditions, catalog: FieldCatalog): ArchivedFieldUse[] {
  return fieldsUsed(conditions)
    .filter((field) => !catalog[field] || catalog[field].archived)
    .map((field) => ({ field, label: catalog[field]?.label ?? field.replace(/^custom\./, "") }));
}

/** Stored conditions are validated on the way in; parse again in case the format grew since. */
function storedConditions(row: ViewRow): Conditions {
  const parsed = ConditionsSchema.safeParse(row.conditions);
  // Something unreadable lists nothing rather than everything.
  return parsed.success ? parsed.data : { all: [{ field: "status", op: "in", value: [] }] };
}

function storedSort(row: ViewRow): ViewSort {
  const parsed = ViewSort.safeParse(row.sort);
  return parsed.success ? parsed.data : {};
}

/**
 * Checks the conditions fit the fields. `allowArchived` lists archived
 * fields the view already used, which may stay (so an old view can still be
 * renamed or edited); new uses of archived fields are refused.
 */
function checkConditions(conditions: Conditions, catalog: FieldCatalog, allowArchived: string[] = []): void {
  const issues: Record<string, string> = {};
  for (const issue of validateConditions(conditions, catalog)) issues[`conditions.${issue.path}`] = issue.message;
  for (const use of archivedFieldsIn(conditions, catalog)) {
    if (catalog[use.field] && !allowArchived.includes(use.field)) issues.conditions = `${use.label} was archived. Remove it from the view.`;
  }
  if (Object.keys(issues).length) throw new ValidationFailed(issues);
}

type ListedRow = ViewRow & { creatorName: string | null; prefPosition: number | null; hidden: boolean | null; isDefault: boolean | null };

function viewDto(actor: Actor, row: ListedRow, catalog: FieldCatalog): ViewDto {
  const conditions = storedConditions(row);
  return {
    id: row.id,
    name: row.name,
    visibility: row.visibility,
    conditions,
    sort: storedSort(row),
    position: row.position,
    createdBy: row.createdBy ? { id: row.createdBy, name: row.creatorName ?? "" } : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    hidden: row.hidden ?? false,
    isDefault: row.isDefault ?? false,
    archivedFields: archivedFieldsIn(conditions, catalog),
    canEdit: canEdit(actor, row),
    canShare: can(actor, "views.shared.manage"),
  };
}

/**
 * Views this person can see, with their own settings, in no particular
 * order. `extra` narrows it further (pass it here: a second .where() would
 * replace the visibility check, not add to it).
 */
function visibleViewsQuery(db: Db, actor: Actor, extra?: SQL) {
  const mine = actor.type === "user" && actor.id ? and(eq(ticketViews.visibility, "private"), eq(ticketViews.createdBy, actor.id)) : sql`false`;
  return db
    .select({
      id: ticketViews.id,
      name: ticketViews.name,
      visibility: ticketViews.visibility,
      createdBy: ticketViews.createdBy,
      conditions: ticketViews.conditions,
      sort: ticketViews.sort,
      position: ticketViews.position,
      createdAt: ticketViews.createdAt,
      updatedAt: ticketViews.updatedAt,
      creatorName: users.name,
      prefPosition: ticketViewPrefs.position,
      hidden: ticketViewPrefs.hidden,
      isDefault: ticketViewPrefs.isDefault,
    })
    .from(ticketViews)
    .leftJoin(users, eq(users.id, ticketViews.createdBy))
    .leftJoin(ticketViewPrefs, and(eq(ticketViewPrefs.viewId, ticketViews.id), eq(ticketViewPrefs.userId, actor.id ?? sql`null::uuid`)))
    .where(and(or(eq(ticketViews.visibility, "shared"), mine), extra));
}

/**
 * The sidebar order: views this person placed themselves first (in their
 * order), then shared views in the team's order, then their private views,
 * oldest first.
 */
function inListOrder(rows: ListedRow[]): ListedRow[] {
  const placed = (r: ListedRow) => (r.prefPosition ?? 0) > 0;
  const group = (r: ListedRow) => (placed(r) ? 0 : r.visibility === "shared" ? 1 : 2);
  return [...rows].sort((a, b) => {
    const g = group(a) - group(b);
    if (g !== 0) return g;
    if (group(a) === 0) return a.prefPosition! - b.prefPosition!;
    if (group(a) === 1 && a.position !== b.position) return a.position - b.position;
    return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
  });
}

async function loadVisibleRows(db: Db, actor: Actor): Promise<ListedRow[]> {
  const rows = await visibleViewsQuery(db, actor).orderBy(asc(ticketViews.createdAt)).limit(MAX_VISIBLE_VIEWS);
  return inListOrder(rows);
}

async function loadView(db: Db, actor: Actor, id: string): Promise<ListedRow> {
  const [row] = await visibleViewsQuery(db, actor, eq(ticketViews.id, id)).limit(1);
  // visibleViewsQuery already hides other people's private views; canView covers actors without ticket.read.
  if (!row || !canView(actor, row)) throw new NotFound("There's no saved view with this id");
  return row;
}

function requirePerson(actor: Actor): string {
  if (actor.type !== "user" || !actor.id) throw new Forbidden("Only a person can save views");
  return actor.id;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** Every view this person sees (their private ones and all shared ones), in their sidebar order. */
export async function listViews(actor: Actor): Promise<ViewDto[]> {
  assertCan(actor, "ticket.read");
  const db = getDb();
  const [rows, catalog] = await Promise.all([loadVisibleRows(db, actor), loadFieldCatalog(db)]);
  return rows.map((row) => viewDto(actor, row, catalog));
}

export async function getView(actor: Actor, input: z.input<typeof Id>): Promise<ViewDto> {
  assertCan(actor, "ticket.read");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const [row, catalog] = await Promise.all([loadView(db, actor, id), loadFieldCatalog(db)]);
  return viewDto(actor, row, catalog);
}

/** Who is looking, for "$me" and "$myTeams". Nobody (and no departments) for non-user actors. */
async function viewerContext(db: Db, actor: Actor, now: Date): Promise<EvaluationContext> {
  if (actor.type !== "user" || !actor.id) return { me: null, myTeams: [], now };
  return { me: actor.id, myTeams: await teamIdsOfUser(actor.id, db), now };
}

/**
 * How many tickets each view holds, for the sidebar. Only views the person
 * hasn't hidden, at most MAX_COUNTED_VIEWS in list order, and all in one
 * query: one count(*) per view over a single pass of the tickets table.
 */
export async function countViews(actor: Actor): Promise<ViewCount[]> {
  assertCan(actor, "ticket.read");
  const db = getDb();
  const [rows, catalog] = await Promise.all([loadVisibleRows(db, actor), loadFieldCatalog(db)]);
  const counted = rows.filter((r) => !r.hidden).slice(0, MAX_COUNTED_VIEWS);
  if (counted.length === 0) return [];
  const live = liveCatalog(catalog);
  // One "now" for every view, so they agree with each other.
  const context = await viewerContext(db, actor, new Date());
  const columns = counted.map(
    // Runbook task tickets count only in views that ask about them, as in the list.
    (row, i) => sql`count(*) filter (where ${compileConditions(taskTicketsDefault(storedConditions(row)), live, context)})::int as ${sql.identifier(`c${i}`)}`,
  );
  // Only tickets this person may see count (their departments, assigned, shared).
  const [result] = (await db.execute(
    sql`select ${sql.join(columns, sql`, `)} from ${tickets} where ${ticketAccessWhere(actor)}`,
  )) as unknown as Record<string, number>[];
  return counted.map((row, i) => ({ viewId: row.id, count: Number(result[`c${i}`]) }));
}

/**
 * The where-clause for a saved view or for conditions from the filter bar,
 * for tickets.list. "$me" is the person asking; archived fields count as
 * empty (and are listed, for the warning). Internal: tickets.list has
 * already checked ticket.read.
 */
export async function ticketFilterForView(actor: Actor, input: z.input<typeof ViewFilterInput>, now: Date = new Date()): Promise<ViewFilter> {
  const data = parseInput(ViewFilterInput, input);
  const db = getDb();
  const catalog = await loadFieldCatalog(db);
  let conditions: Conditions;
  let sort: ViewSort = {};
  if ("viewId" in data) {
    const row = await loadView(db, actor, data.viewId);
    conditions = storedConditions(row);
    sort = storedSort(row);
  } else {
    conditions = data.conditions;
    // Filter-bar conditions may still name archived fields (an old link); those count as empty.
    const issues = validateConditions(conditions, catalog);
    if (issues.length) throw new ValidationFailed(Object.fromEntries(issues.map((i) => [`conditions.${i.path}`, i.message])));
  }
  // ANDed with the access rule, so a view never reaches past what the person may see.
  // Runbook task tickets stay out unless the conditions ask about them (the same rule as the counts).
  const where = and(
    ticketAccessWhere(actor),
    compileConditions(taskTicketsDefault(conditions), liveCatalog(catalog), await viewerContext(db, actor, now)),
  )!;
  return { where, sort, archivedFields: archivedFieldsIn(conditions, catalog) };
}

// ---------------------------------------------------------------------------
// Changing views
// ---------------------------------------------------------------------------

export async function createView(actor: Actor, input: z.input<typeof CreateViewInput>): Promise<ViewDto> {
  const data = parseInput(CreateViewInput, input);
  assertCan(actor, data.shared ? "views.shared.manage" : "views.private.manage");
  const userId = requirePerson(actor);
  const db = getDb();
  checkConditions(data.conditions, await loadFieldCatalog(db));
  const id = await db.transaction(async (tx) => {
    // New shared views go to the end of the team's list.
    const [{ next }] = await tx
      .select({ next: sql<number>`coalesce(max(${ticketViews.position}), -1)::int + 1` })
      .from(ticketViews)
      .where(eq(ticketViews.visibility, "shared"));
    const [row] = await tx
      .insert(ticketViews)
      .values({
        name: data.name,
        visibility: data.shared ? "shared" : "private",
        createdBy: userId,
        conditions: data.conditions,
        sort: data.sort,
        position: data.shared ? next : 0,
      })
      .returning({ id: ticketViews.id });
    if (data.shared) {
      await writeAdminEvent(tx, actor, { type: "view_created", entity: "view", entityId: row.id, newValue: { name: data.name, conditions: data.conditions, sort: data.sort } });
    }
    return row.id;
  });
  return getView(actor, { id });
}

export async function updateView(actor: Actor, input: z.input<typeof UpdateViewInput>): Promise<ViewDto> {
  assertCan(actor, "ticket.read");
  const data = parseInput(UpdateViewInput, input);
  const db = getDb();
  const row = await loadView(db, actor, data.id);
  assertEdit(actor, row);
  if (data.conditions) {
    const catalog = await loadFieldCatalog(db);
    checkConditions(data.conditions, catalog, archivedFieldsIn(storedConditions(row), catalog).map((f) => f.field));
  }
  const patch = {
    ...(data.name !== undefined && { name: data.name }),
    ...(data.conditions !== undefined && { conditions: data.conditions }),
    ...(data.sort !== undefined && { sort: data.sort }),
  };
  if (Object.keys(patch).length === 0) return getView(actor, { id: row.id });
  await db.transaction(async (tx) => {
    await tx.update(ticketViews).set(patch).where(eq(ticketViews.id, row.id));
    if (row.visibility === "shared") {
      await writeAdminEvent(tx, actor, {
        type: "view_updated",
        entity: "view",
        entityId: row.id,
        oldValue: { name: row.name, conditions: row.conditions, sort: row.sort },
        newValue: { name: data.name ?? row.name, conditions: data.conditions ?? row.conditions, sort: data.sort ?? row.sort },
      });
    }
  });
  return getView(actor, { id: row.id });
}

export async function deleteView(actor: Actor, input: z.input<typeof Id>): Promise<void> {
  assertCan(actor, "ticket.read");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const row = await loadView(db, actor, id);
  assertEdit(actor, row);
  await db.transaction(async (tx) => {
    // Everyone's settings for it go with it (foreign key cascade).
    await tx.delete(ticketViews).where(eq(ticketViews.id, id));
    if (row.visibility === "shared") {
      await writeAdminEvent(tx, actor, { type: "view_deleted", entity: "view", entityId: id, oldValue: { name: row.name, conditions: row.conditions, sort: row.sort } });
    }
  });
}

/**
 * Share a view with everyone, or make it private to its creator again
 * (admins only). A view with no creator (built in, or its creator was
 * deleted) can't go private: nobody would see it. Delete it instead.
 */
export async function setViewVisibility(actor: Actor, input: z.input<typeof SetViewVisibilityInput>): Promise<ViewDto> {
  assertCan(actor, "views.shared.manage");
  const { id, visibility } = parseInput(SetViewVisibilityInput, input);
  const db = getDb();
  const row = await loadView(db, actor, id);
  if (row.visibility === visibility) return getView(actor, { id });
  if (visibility === "private" && !row.createdBy) throw new Conflict("This view has no owner to keep it private. Delete it instead.");
  await db.transaction(async (tx) => {
    const [{ next }] = await tx
      .select({ next: sql<number>`coalesce(max(${ticketViews.position}), -1)::int + 1` })
      .from(ticketViews)
      .where(eq(ticketViews.visibility, "shared"));
    await tx
      .update(ticketViews)
      .set({ visibility, position: visibility === "shared" ? next : 0 })
      .where(eq(ticketViews.id, id));
    if (visibility === "private") {
      // Other people's settings for a view they can no longer see.
      await tx.delete(ticketViewPrefs).where(and(eq(ticketViewPrefs.viewId, id), sql`${ticketViewPrefs.userId} <> ${row.createdBy}`));
    }
    await writeAdminEvent(tx, actor, {
      type: visibility === "shared" ? "view_shared" : "view_unshared",
      entity: "view",
      entityId: id,
      oldValue: { visibility: row.visibility },
      newValue: { visibility },
      meta: { name: row.name },
    });
  });
  return getView(actor, { id });
}

/** "Save as my view": a private copy of any view you can see, to change as you like. */
export async function copyView(actor: Actor, input: z.input<typeof CopyViewInput>): Promise<ViewDto> {
  assertCan(actor, "views.private.manage");
  const { id, name } = parseInput(CopyViewInput, input);
  const userId = requirePerson(actor);
  const db = getDb();
  const source = await loadView(db, actor, id);
  const [row] = await db
    .insert(ticketViews)
    .values({
      name: name ?? `${source.name} (copy)`.slice(0, 120),
      visibility: "private",
      createdBy: userId,
      conditions: source.conditions,
      sort: source.sort,
    })
    .returning({ id: ticketViews.id });
  return getView(actor, { id: row.id });
}

// ---------------------------------------------------------------------------
// Order and personal settings
// ---------------------------------------------------------------------------

/**
 * "mine": this person's sidebar order (any views they see). "team": the
 * default order of shared views for everyone (admins). Views left out keep
 * their place after the ones given.
 */
export async function reorderViews(actor: Actor, input: z.input<typeof ReorderViewsInput>): Promise<ViewDto[]> {
  assertCan(actor, "ticket.read");
  const { ids, scope } = parseInput(ReorderViewsInput, input);
  if (new Set(ids).size !== ids.length) throw new ValidationFailed({ ids: "A view is listed twice" });
  const db = getDb();
  const visible = new Map((await loadVisibleRows(db, actor)).map((r) => [r.id, r]));
  const unknown = ids.find((id) => !visible.has(id));
  if (unknown) throw new NotFound("There's no saved view with this id");

  if (scope === "team") {
    assertCan(actor, "views.shared.manage");
    const notShared = ids.find((id) => visible.get(id)!.visibility !== "shared");
    if (notShared) throw new ValidationFailed({ ids: "Only shared views have a team order" });
    await db.transaction(async (tx) => {
      // Given views first, then the other shared views in their old order.
      const rest = [...visible.values()].filter((r) => r.visibility === "shared" && !ids.includes(r.id)).sort((a, b) => a.position - b.position);
      const order = [...ids, ...rest.map((r) => r.id)];
      for (const [position, id] of order.entries()) await tx.update(ticketViews).set({ position }).where(eq(ticketViews.id, id));
      await writeAdminEvent(tx, actor, { type: "views_reordered", entity: "view", newValue: { order } });
    });
  } else {
    const userId = requirePerson(actor);
    await db.transaction(async (tx) => {
      // Positions start at 1: 0 means "not placed by hand".
      for (const [index, viewId] of ids.entries()) {
        await tx
          .insert(ticketViewPrefs)
          .values({ userId, viewId, position: index + 1 })
          .onConflictDoUpdate({ target: [ticketViewPrefs.userId, ticketViewPrefs.viewId], set: { position: index + 1 } });
      }
      // Anything placed before but left out now goes back to the default order.
      await tx
        .update(ticketViewPrefs)
        .set({ position: 0 })
        .where(and(eq(ticketViewPrefs.userId, userId), sql`${ticketViewPrefs.viewId} not in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`));
    });
  }
  return listViews(actor);
}

/** Hide or show a view in your sidebar, or make it the one you open first. */
export async function setViewPrefs(actor: Actor, input: z.input<typeof SetViewPrefsInput>): Promise<ViewDto> {
  assertCan(actor, "ticket.read");
  const { viewId, hidden, isDefault } = parseInput(SetViewPrefsInput, input);
  const userId = requirePerson(actor);
  const db = getDb();
  await loadView(db, actor, viewId);
  await db.transaction(async (tx) => {
    // One default per person (also enforced by a unique index).
    if (isDefault) {
      await tx.update(ticketViewPrefs).set({ isDefault: false }).where(and(eq(ticketViewPrefs.userId, userId), eq(ticketViewPrefs.isDefault, true)));
    }
    const set = { ...(hidden !== undefined && { hidden }), ...(isDefault !== undefined && { isDefault }) };
    await tx
      .insert(ticketViewPrefs)
      .values({ userId, viewId, ...set })
      .onConflictDoUpdate({ target: [ticketViewPrefs.userId, ticketViewPrefs.viewId], set });
  });
  return getView(actor, { id: viewId });
}
