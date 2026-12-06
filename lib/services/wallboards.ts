// TV wallboards: a screen in the office showing live team numbers through a
// secret, read-only link (/wall/uw_...). No one signs in on the TV, so:
//
// - The link's token is the only key. Only its SHA-256 hash is stored, and
//   admins can rotate it (the old link stops at once) or turn it off.
// - A board shows totals only, never ticket subjects, requesters or names,
//   so a screen in a hallway leaks nothing but counts.
// - Its filters are fixed here by an admin, never read from the URL.
// - The link acts as a "wallboard" actor whose only permission is reading
//   its own board (lib/auth/can.ts), so it can't reach any other service.
//
// Signed-in staff see the same numbers at /reports/live (liveBoard below).

import { createHash, randomBytes } from "node:crypto";
import { desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import { rateLimits, tickets, users, wallboards } from "@/lib/db/schema";
import { CHANNELS, TICKET_PRIORITIES } from "@/lib/db/schema/enums";
import { Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { FieldFiltersInput } from "@/lib/reports/definition";
import { agentPublicReply, fieldFilters, IS_DONE, IS_OPEN, ticketScope, type FieldFilters, type ReportField } from "@/lib/reports/sql";
import { dayIn, isTimeZone, startOfDay } from "@/lib/reports/time";
import { getSetting, writeAdminEvent } from "@/lib/settings";
import { DEFAULT_TILES, WALLBOARD_TILE_INFO, WALLBOARD_TILES, type WallboardTileKind } from "@/lib/reports/wallboard-tiles";
import { parseInput } from "./shared";
import { slaFilter } from "./tickets";

// ---------------------------------------------------------------------------
// What a board can show
// ---------------------------------------------------------------------------

// The tile list and labels live in lib/reports/wallboard-tiles.ts, so the
// admin page (a client component) can use them without this module.
export { DEFAULT_TILES, WALLBOARD_TILE_INFO, WALLBOARD_TILES, type WallboardTileKind };

export type WallboardTile = {
  kind: WallboardTileKind;
  label: string;
  unit: "count" | "duration";
  /** Null when there's nothing to measure (no replies yet today). */
  value: number | null;
  /** For open_by_priority: one count per priority. */
  groups?: { key: string; label: string; value: number }[];
};

export type WallboardData = {
  name: string;
  timeZone: string;
  refreshSeconds: number;
  /** When these numbers were counted (ISO). */
  generatedAt: string;
  tiles: WallboardTile[];
};

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const CustomFilterValue = z.union([z.string().max(200), z.array(z.string().max(200)).min(1).max(50), z.number(), z.boolean()]);

/** The fixed filters a board may have. No status: the tiles decide which statuses count. */
export const WallboardFiltersInput = z
  .object({
    priority: z.array(z.enum(TICKET_PRIORITIES)).max(10).optional(),
    category: z.array(z.string().max(100)).max(50).optional(),
    assigneeId: z.array(z.union([z.string().uuid(), z.literal("none")])).max(50).optional(),
    channel: z.array(z.enum(CHANNELS)).max(10).optional(),
    /** Departments the board shows, sub-departments included. Empty or missing: all of them (a TV has no viewer to scope by). */
    team: z.array(z.string().uuid()).max(50).optional(),
    tag: z.string().max(50).optional(),
    custom: z.record(z.string().max(64), CustomFilterValue).optional(),
    // HR Runbooks (Rule 7), the same choices as the report filters. Runbook
    // task tickets stay off a board unless "Is runbook task" asks for them.
    isRunbookTask: FieldFiltersInput.shape.isRunbookTask,
    runbookKind: FieldFiltersInput.shape.runbookKind,
    runbookState: FieldFiltersInput.shape.runbookState,
    createdVia: FieldFiltersInput.shape.createdVia,
    confidential: FieldFiltersInput.shape.confidential,
    due: FieldFiltersInput.shape.due,
    // Merged tickets (duplicates) stay off a board unless asked for, like every report.
    includeMerged: FieldFiltersInput.shape.includeMerged,
    isMerged: FieldFiltersInput.shape.isMerged,
  })
  .strict();

const Tiles = z
  .array(z.enum(WALLBOARD_TILES))
  .min(1, "Pick at least one number to show")
  .max(WALLBOARD_TILES.length)
  .refine((t) => new Set(t).size === t.length, "Each number can only be shown once");

const Name = z.string().trim().min(1, "Give it a name").max(120, "Keep the name under 120 characters");

export const CreateWallboardInput = z.object({
  name: Name,
  tiles: Tiles.default(DEFAULT_TILES),
  filters: WallboardFiltersInput.default({}),
  refreshSeconds: z.number().int().min(30).max(600).default(60),
  /** The link stops working after this many days; leave out for no end date. */
  expiresInDays: z.number().int().min(1).max(365).nullish(),
});

export const UpdateWallboardInput = z.object({
  id: z.string().uuid(),
  name: Name.optional(),
  tiles: Tiles.optional(),
  filters: WallboardFiltersInput.optional(),
  refreshSeconds: z.number().int().min(30).max(600).optional(),
  expiresInDays: z.number().int().min(1).max(365).nullish(),
});

const Id = z.object({ id: z.string().uuid() });

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

const TOKEN_PATTERN = /^uw_[A-Za-z0-9_-]{32}$/;

/** A new secret link token: "uw_" and 24 random bytes. */
function newToken(): string {
  return `uw_${randomBytes(24).toString("base64url")}`;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
/** Enough of the token for admins to tell links apart, not enough to guess it. */
const prefixOf = (token: string) => token.slice(0, 7);

export type WallboardStatus = "active" | "revoked" | "expired";

export type WallboardDto = {
  id: string;
  name: string;
  tokenPrefix: string;
  tiles: WallboardTileKind[];
  filters: z.infer<typeof WallboardFiltersInput>;
  refreshSeconds: number;
  expiresAt: string | null;
  revokedAt: string | null;
  lastSeenAt: string | null;
  createdBy: { id: string; name: string };
  createdAt: string;
  status: WallboardStatus;
};

type Row = typeof wallboards.$inferSelect;

function statusOf(row: Pick<Row, "revokedAt" | "expiresAt">, now = Date.now()): WallboardStatus {
  if (row.revokedAt) return "revoked";
  if (row.expiresAt && row.expiresAt.getTime() <= now) return "expired";
  return "active";
}

function toDto(row: Row & { creatorName: string }): WallboardDto {
  const tiles = z.array(z.enum(WALLBOARD_TILES)).safeParse(row.tiles);
  const filters = WallboardFiltersInput.safeParse(row.filters);
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    tiles: tiles.success ? tiles.data : DEFAULT_TILES,
    filters: filters.success ? filters.data : {},
    refreshSeconds: row.refreshSeconds,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    createdBy: { id: row.createdBy, name: row.creatorName },
    createdAt: row.createdAt.toISOString(),
    status: statusOf(row),
  };
}

const expiry = (days: number | null | undefined) => (days ? new Date(Date.now() + days * 86_400_000) : null);

// ---------------------------------------------------------------------------
// Managing boards (admins)
// ---------------------------------------------------------------------------

async function loadBoard(db: Db, id: string) {
  const [row] = await db
    .select({ board: wallboards, creatorName: users.name })
    .from(wallboards)
    .innerJoin(users, eq(users.id, wallboards.createdBy))
    .where(eq(wallboards.id, id))
    .limit(1);
  if (!row) throw new NotFound("There's no wallboard with this id");
  return { ...row.board, creatorName: row.creatorName };
}

export async function listWallboards(actor: Actor): Promise<WallboardDto[]> {
  assertCan(actor, "wallboards.manage");
  const rows = await getDb()
    .select({ board: wallboards, creatorName: users.name })
    .from(wallboards)
    .innerJoin(users, eq(users.id, wallboards.createdBy))
    .orderBy(desc(wallboards.createdAt));
  return rows.map((r) => toDto({ ...r.board, creatorName: r.creatorName }));
}

async function checkFilters(filters: FieldFilters) {
  // An unknown custom field or department is caught now, not on the TV.
  fieldFilters(filters, await loadFields());
  const teamIds = [...new Set(filters.team ?? [])];
  if (teamIds.length) {
    const found = (await getDb().execute(sql`
      select count(*)::int as n from teams where archived_at is null and id::text in (${sql.join(
        teamIds.map((id) => sql`${id}`),
        sql`, `,
      )})`)) as unknown as { n: number }[];
    if (Number(found[0]?.n ?? 0) !== teamIds.length) throw new ValidationFailed({ team: "Pick departments that exist" });
  }
}

/** Makes a board. The link (with its token) is returned this once and never again. */
export async function createWallboard(actor: Actor, input: z.input<typeof CreateWallboardInput>): Promise<{ wallboard: WallboardDto; token: string }> {
  assertCan(actor, "wallboards.manage");
  if (!actor.id) throw new Forbidden("Only a person can make wallboards");
  const data = parseInput(CreateWallboardInput, input);
  await checkFilters(data.filters);
  const token = newToken();
  const db = getDb();
  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(wallboards)
      .values({
        name: data.name,
        createdBy: actor.id!,
        tokenHash: hashToken(token),
        tokenPrefix: prefixOf(token),
        tiles: data.tiles,
        filters: data.filters,
        refreshSeconds: data.refreshSeconds,
        expiresAt: expiry(data.expiresInDays),
      })
      .returning({ id: wallboards.id });
    // Never the token itself, not even in the audit log.
    await writeAdminEvent(tx, actor, {
      type: "wallboard_created",
      entity: "wallboard",
      entityId: row.id,
      newValue: { name: data.name, tiles: data.tiles, filters: data.filters, refreshSeconds: data.refreshSeconds, expiresInDays: data.expiresInDays ?? null },
    });
    return row.id;
  });
  return { wallboard: toDto(await loadBoard(db, id)), token };
}

export async function updateWallboard(actor: Actor, input: z.input<typeof UpdateWallboardInput>): Promise<WallboardDto> {
  assertCan(actor, "wallboards.manage");
  const data = parseInput(UpdateWallboardInput, input);
  const db = getDb();
  const before = await loadBoard(db, data.id);
  if (data.filters) await checkFilters(data.filters);
  const patch = {
    ...(data.name !== undefined && { name: data.name }),
    ...(data.tiles !== undefined && { tiles: data.tiles }),
    ...(data.filters !== undefined && { filters: data.filters }),
    ...(data.refreshSeconds !== undefined && { refreshSeconds: data.refreshSeconds }),
    ...(data.expiresInDays !== undefined && { expiresAt: expiry(data.expiresInDays) }),
  };
  await db.transaction(async (tx) => {
    await tx.update(wallboards).set(patch).where(eq(wallboards.id, data.id));
    await writeAdminEvent(tx, actor, {
      type: "wallboard_updated",
      entity: "wallboard",
      entityId: data.id,
      oldValue: { name: before.name, tiles: before.tiles, filters: before.filters, refreshSeconds: before.refreshSeconds },
      newValue: { ...patch, expiresAt: "expiresAt" in patch ? (patch.expiresAt?.toISOString() ?? null) : undefined },
    });
  });
  return toDto(await loadBoard(db, data.id));
}

/** A new link for the board. The old one stops working at once. Also turns a revoked board back on. */
export async function rotateWallboardLink(actor: Actor, input: z.input<typeof Id>): Promise<{ wallboard: WallboardDto; token: string }> {
  assertCan(actor, "wallboards.manage");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const before = await loadBoard(db, id);
  const token = newToken();
  await db.transaction(async (tx) => {
    await tx.update(wallboards).set({ tokenHash: hashToken(token), tokenPrefix: prefixOf(token), revokedAt: null, lastSeenAt: null }).where(eq(wallboards.id, id));
    await writeAdminEvent(tx, actor, { type: "wallboard_link_rotated", entity: "wallboard", entityId: id, meta: { name: before.name, oldPrefix: before.tokenPrefix, newPrefix: prefixOf(token) } });
  });
  return { wallboard: toDto(await loadBoard(db, id)), token };
}

/** Turns the link off. The board and its settings stay, so a new link can be made later. */
export async function revokeWallboard(actor: Actor, input: z.input<typeof Id>): Promise<WallboardDto> {
  assertCan(actor, "wallboards.manage");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const before = await loadBoard(db, id);
  if (!before.revokedAt) {
    await db.transaction(async (tx) => {
      await tx.update(wallboards).set({ revokedAt: new Date() }).where(eq(wallboards.id, id));
      await writeAdminEvent(tx, actor, { type: "wallboard_revoked", entity: "wallboard", entityId: id, meta: { name: before.name, prefix: before.tokenPrefix } });
    });
  }
  return toDto(await loadBoard(db, id));
}

export async function deleteWallboard(actor: Actor, input: z.input<typeof Id>): Promise<void> {
  assertCan(actor, "wallboards.manage");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const before = await loadBoard(db, id);
  await db.transaction(async (tx) => {
    await tx.delete(wallboards).where(eq(wallboards.id, id));
    await writeAdminEvent(tx, actor, { type: "wallboard_deleted", entity: "wallboard", entityId: id, oldValue: { name: before.name } });
  });
}

// ---------------------------------------------------------------------------
// The public link
// ---------------------------------------------------------------------------

/** Looks a token up: the board's id if the link works, else null. */
async function lookUp(token: string): Promise<{ id: string; hash: string } | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const hash = hashToken(token);
  const db = getDb();
  const [row] = await db
    .select({ id: wallboards.id, revokedAt: wallboards.revokedAt, expiresAt: wallboards.expiresAt, lastSeenAt: wallboards.lastSeenAt })
    .from(wallboards)
    .where(eq(wallboards.tokenHash, hash))
    .limit(1);
  if (!row || statusOf(row) !== "active") return null;
  // "Last seen" tells admins which screens are still on. Once a minute is plenty.
  if (!row.lastSeenAt || Date.now() - row.lastSeenAt.getTime() > 60_000) {
    await db.update(wallboards).set({ lastSeenAt: new Date() }).where(eq(wallboards.id, row.id));
  }
  return { id: row.id, hash };
}

/**
 * The board a link token opens, or null if the token is malformed, unknown,
 * turned off or expired. No rate limit: the public routes use openWallboardLink.
 */
export async function resolveWallboardToken(token: string): Promise<{ id: string } | null> {
  const board = await lookUp(token);
  return board && { id: board.id };
}

/**
 * Rate limits for the public link, per minute. Two separate kinds of bucket,
 * so one can never block the other:
 * - Each working link has its own. A board refreshes every 30 s at most, so
 *   it never gets near 12, and a leaked link can't be used to hammer the database.
 * - Failed lookups (guessed, old or turned-off links) count per client
 *   address, or in one shared bucket when the install has no trusted address
 *   (lib/auth/client-ip.ts). A guessing flood fills only these, so the TVs
 *   with working links carry on.
 */
export const WALLBOARD_LIMITS = { perBoard: 12, failedPerAddress: 20, failedOverall: 120 } as const;

/** Counts one request against a bucket and says whether it's still under the limit. Postgres-backed, so it works on serverless. */
async function underLimit(key: string, limit: number): Promise<boolean> {
  const [row] = await getDb()
    .insert(rateLimits)
    .values({ key, count: 1, windowStart: new Date() })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${rateLimits.windowStart} < now() - interval '1 minute' then 1 else ${rateLimits.count} + 1 end`,
        windowStart: sql`case when ${rateLimits.windowStart} < now() - interval '1 minute' then now() else ${rateLimits.windowStart} end`,
      },
    })
    .returning({ count: rateLimits.count });
  return row.count <= limit;
}

export type OpenedLink = { status: "ok"; id: string } | { status: "not_found" } | { status: "rate_limited" };

/**
 * Opens a wallboard link for the public routes, with the rate limits above.
 * `clientIp` must come only from the proxy's own header (CLIENT_IP_HEADER_NAME),
 * never X-Forwarded-For; null when the install has no trusted address.
 */
export async function openWallboardLink(token: string, clientIp: string | null): Promise<OpenedLink> {
  const board = await lookUp(token);
  if (board) {
    // Keyed by the token's hash: a new link starts a fresh bucket, and the key holds no secret.
    return (await underLimit(`wallboard:board:${board.hash}`, WALLBOARD_LIMITS.perBoard)) ? { status: "ok", id: board.id } : { status: "rate_limited" };
  }
  const allowed = clientIp
    ? await underLimit(`wallboard:failed:${clientIp}`, WALLBOARD_LIMITS.failedPerAddress)
    : await underLimit("wallboard:failed", WALLBOARD_LIMITS.failedOverall);
  return allowed ? { status: "not_found" } : { status: "rate_limited" };
}

/** The numbers for one board, read through its own link's actor. */
export async function wallboardData(actor: Actor, wallboardId: string): Promise<WallboardData> {
  assertCan(actor, "wallboard.read", { wallboardId });
  const db = getDb();
  const board = toDto(await loadBoard(db, wallboardId));
  if (board.status !== "active") throw new NotFound("This wallboard is turned off");
  return countTiles(db, { name: board.name, tiles: board.tiles, filters: board.filters, refreshSeconds: board.refreshSeconds });
}

/** The live board for signed-in staff at /reports/live: every number, no filters. */
export async function liveBoard(actor: Actor): Promise<WallboardData> {
  assertCan(actor, "reports.read");
  // Unlike a TV, a signed-in agent only sees their own departments' tickets.
  return countTiles(getDb(), { name: "Live", tiles: [...WALLBOARD_TILES], filters: {}, refreshSeconds: 60 }, ticketScope(actor));
}

/** A preview of a board's numbers for the admin page, without its link. */
export async function previewWallboard(actor: Actor, input: z.input<typeof Id>): Promise<WallboardData> {
  assertCan(actor, "wallboards.manage");
  const { id } = parseInput(Id, input);
  const db = getDb();
  const board = toDto(await loadBoard(db, id));
  return countTiles(db, { name: board.name, tiles: board.tiles, filters: board.filters, refreshSeconds: board.refreshSeconds });
}

// ---------------------------------------------------------------------------
// Counting
// ---------------------------------------------------------------------------

async function loadFields(): Promise<ReportField[]> {
  const rows = (await getDb().execute(sql`
    select key, label, type, options, archived_at is not null as archived
    from field_definitions where entity = 'ticket'`)) as unknown as ReportField[];
  return rows.map((r) => ({ ...r, options: r.options ?? [] }));
}

async function orgTimeZone(): Promise<string> {
  const zone = (await getSetting("org")).timezone;
  return zone && isTimeZone(zone) ? zone : "UTC";
}

const PRIORITY_ORDER = ["urgent", "high", "normal", "low"] as const;
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Every number in one query, all against the same "now" so they agree. */
async function countTiles(
  db: Db,
  board: { name: string; tiles: WallboardTileKind[]; filters: FieldFilters; refreshSeconds: number },
  /** Who's looking, for the live page; boards on a TV pass nothing and rely on their own filters. */
  scope: SQL = sql`true`,
): Promise<WallboardData> {
  const now = new Date();
  const timeZone = await orgTimeZone();
  const today = startOfDay(dayIn(timeZone, now.getTime()), timeZone);
  const at = sql`${now.toISOString()}::timestamptz`;
  const since = sql`${today}::timestamptz`;
  const filters = sql`${fieldFilters(board.filters, await loadFields())} and ${scope}`;
  // slaFilter is written against the unaliased tickets table, so it runs in a subquery on the same row.
  const sla = (kind: "soon" | "breached"): SQL => sql`exists (select 1 from ${tickets} where ${tickets.id} = t.id and ${slaFilter(kind, now)})`;
  const resolvedToday = sql`${IS_DONE} and t.resolved_at >= ${since} and t.resolved_at <= ${at}`;

  const rows = await db.transaction(async (tx) => {
    // The same reason as the report queries: JIT compiling costs more than these small counts.
    await tx.execute(sql`set local jit = off`);
    return (await tx.execute(sql`
      select
        count(*) filter (where ${IS_OPEN})::int as open_now,
        count(*) filter (where ${IS_OPEN} and t.assignee_id is null)::int as unassigned,
        count(*) filter (where t.created_at >= ${since} and t.created_at <= ${at})::int as new_today,
        count(*) filter (where ${resolvedToday})::int as resolved_today,
        count(*) filter (where ${resolvedToday} and t.resolved_by = 'ai' and not ${agentPublicReply(sql`t.id`)})::int as ai_resolved_today,
        percentile_cont(0.5) within group (order by extract(epoch from t.first_response_at - t.created_at))
          filter (where t.first_response_at >= ${since} and t.first_response_at <= ${at}) as first_response_today,
        count(*) filter (where ${sla("breached")})::int as sla_breached,
        count(*) filter (where ${sla("soon")})::int as sla_soon,
        max(extract(epoch from ${at} - t.created_at)) filter (where ${IS_OPEN}) as oldest_open,
        count(*) filter (where ${IS_OPEN} and t.priority = 'urgent')::int as p_urgent,
        count(*) filter (where ${IS_OPEN} and t.priority = 'high')::int as p_high,
        count(*) filter (where ${IS_OPEN} and t.priority = 'normal')::int as p_normal,
        count(*) filter (where ${IS_OPEN} and t.priority = 'low')::int as p_low
      from tickets t
      where ${filters}
        -- Only rows that can count, so indexes do the work on a big helpdesk.
        and (${IS_OPEN} or t.created_at >= ${since} or t.resolved_at >= ${since} or t.first_response_at >= ${since}
          or t.first_response_due_at is not null or t.resolution_due_at is not null)`)) as unknown as Record<string, unknown>[];
  });
  const r = rows[0] ?? {};
  const count = (k: string) => Number(r[k] ?? 0);
  const maybe = (k: string) => (r[k] === null || r[k] === undefined ? null : Number(r[k]));

  const tiles = board.tiles.map((kind): WallboardTile => {
    const label = WALLBOARD_TILE_INFO[kind].label;
    switch (kind) {
      case "first_response_today":
      case "oldest_open":
        return { kind, label, unit: "duration", value: maybe(kind) };
      case "open_by_priority": {
        const groups = PRIORITY_ORDER.filter((p) => TICKET_PRIORITIES.includes(p)).map((p) => ({ key: p, label: title(p), value: count(`p_${p}`) }));
        return { kind, label, unit: "count", value: groups.reduce((s, g) => s + g.value, 0), groups };
      }
      default:
        return { kind, label, unit: "count", value: count(kind) };
    }
  });
  return { name: board.name, timeZone, refreshSeconds: board.refreshSeconds, generatedAt: now.toISOString(), tiles };
}
