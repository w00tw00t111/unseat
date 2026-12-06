// Teams, called "Departments" everywhere people see them (Microsoft Teams is
// a planned channel, so "Teams" in the UI would confuse). A tree up to three
// levels deep (IT › Infrastructure › Network), the people in each team, and
// which team new tickets land in.
//
// Agents see the tickets of their teams and every sub-team below them (the
// rule itself is lib/auth/ticket-access.ts). Only admins change teams and
// members, and every change goes to the admin audit log. Teams are archived,
// never deleted: old tickets and reports still name them.
//
// Who may do what (lib/auth/can.ts):
// - ticket.read: see the tree (for pickers and labels)
// - teams.manage: everything else (admins)

import { and, asc, count, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import { teamMembers, teams, tickets, users } from "@/lib/db/schema";
import { TEAM_ROLES } from "@/lib/db/schema/enums";
import { Conflict, NotFound, ValidationFailed } from "@/lib/errors";
import { writeAdminEvent } from "@/lib/settings";
import type { TeamNode } from "@/lib/workflows/conditions";
import { parseInput } from "./shared";

/** The team every install starts with (migration 0013). */
export const DEFAULT_TEAM_ID = "00000000-0000-4000-8000-00000000c001";
/** IT › Infrastructure › Network is as deep as it goes. */
export const MAX_TEAM_DEPTH = 3;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbOrTx = Db | Tx;
type TeamRow = typeof teams.$inferSelect;
type TeamRole = (typeof TEAM_ROLES)[number];

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const Id = z.object({ id: z.uuid() });
const Name = z.string().trim().min(1, "Give the department a name").max(80, "Keep the name under 80 characters");

export const ListTeamsInput = z.object({ includeArchived: z.boolean().default(false) });
export const CreateTeamInput = z.object({ name: Name, parentId: z.uuid().nullish() });
export const UpdateTeamInput = Id.extend({
  name: Name.optional(),
  /** Move under another team; null makes it a top-level team. */
  parentId: z.uuid().nullable().optional(),
});
export const MemberInput = z.object({ teamId: z.uuid(), userId: z.uuid() });
export const AddMemberInput = MemberInput.extend({ role: z.enum(TEAM_ROLES).default("member") });
export const SetMemberRoleInput = MemberInput.extend({ role: z.enum(TEAM_ROLES) });
export const SetUserTeamsInput = z.object({ userId: z.uuid(), teamIds: z.array(z.uuid()).max(100) });

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type TeamDto = {
  id: string;
  name: string;
  parentId: string | null;
  /** 0 for a top-level team, up to 2. */
  depth: number;
  /** "IT › Network": the names from the top down. */
  label: string;
  isDefault: boolean;
  archived: boolean;
  position: number;
  memberCount: number;
};

export type TeamMemberDto = { userId: string; name: string; email: string; role: TeamRole };
export type TeamDetailDto = TeamDto & { members: TeamMemberDto[] };

// ---------------------------------------------------------------------------
// The tree (pure helpers, exported for tests)
// ---------------------------------------------------------------------------

type TreeNode = { id: string; parentId: string | null };

/** The team and every team above it, nearest first. Stops at a loop rather than spinning. */
export function ancestorsOf(id: string, parents: ReadonlyMap<string, string | null>): string[] {
  const chain: string[] = [];
  let current: string | null | undefined = id;
  while (current && !chain.includes(current)) {
    chain.push(current);
    current = parents.get(current);
  }
  return chain;
}

/** How many levels the team's subtree has (1 for a team with no sub-teams). */
export function subtreeHeight(id: string, nodes: readonly TreeNode[]): number {
  const kids = nodes.filter((n) => n.parentId === id);
  return 1 + Math.max(0, ...kids.map((k) => subtreeHeight(k.id, nodes.filter((n) => n.id !== id))));
}

/**
 * Why moving `id` under `parentId` isn't allowed, or null when it is: not
 * under itself or its own sub-teams (a loop), and the result no deeper than
 * MAX_TEAM_DEPTH levels.
 */
export function checkPlacement(id: string | null, parentId: string | null, nodes: readonly TreeNode[]): string | null {
  if (!parentId) return id ? (subtreeHeight(id, nodes) > MAX_TEAM_DEPTH ? "That would nest departments too deeply." : null) : null;
  const parents = new Map(nodes.map((n) => [n.id, n.parentId]));
  const above = ancestorsOf(parentId, parents);
  if (id && above.includes(id)) return "A department can't go under itself or one of its own sub-departments.";
  const height = id ? subtreeHeight(id, nodes) : 1;
  if (above.length + height > MAX_TEAM_DEPTH) return `Departments go at most ${MAX_TEAM_DEPTH} levels deep.`;
  return null;
}

/** Teams in tree order (parents before their sub-teams, siblings by position then name), with depth and label. */
export function inTreeOrder<T extends TreeNode & { name: string; position: number }>(rows: readonly T[]): (T & { depth: number; label: string })[] {
  const out: (T & { depth: number; label: string })[] = [];
  const ids = new Set(rows.map((r) => r.id));
  const byParent = (parent: string | null) =>
    rows
      .filter((r) => (parent === null ? r.parentId === null || !ids.has(r.parentId) : r.parentId === parent))
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const walk = (parent: string | null, depth: number, path: string[]) => {
    if (depth > 10) return; // a broken tree never loops forever
    for (const row of byParent(parent)) {
      const label = [...path, row.name].join(" › ");
      out.push({ ...row, depth, label });
      walk(row.id, depth + 1, [...path, row.name]);
    }
  };
  walk(null, 0, []);
  return out;
}

// ---------------------------------------------------------------------------
// Internal helpers (also used by other services)
// ---------------------------------------------------------------------------

/** The team ids a user is directly in. */
export async function teamIdsOfUser(userId: string, db: DbOrTx = getDb()): Promise<string[]> {
  const rows = await db.select({ teamId: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.userId, userId));
  return rows.map((r) => r.teamId);
}

/** These teams and every team below them (archived ones included). */
export async function subtreeIds(teamIds: readonly string[], db: DbOrTx = getDb()): Promise<string[]> {
  if (teamIds.length === 0) return [];
  const all = await db.select({ id: teams.id, parentId: teams.parentId }).from(teams);
  const parents = new Map(all.map((t) => [t.id, t.parentId]));
  return all.filter((t) => ancestorsOf(t.id, parents).some((a) => teamIds.includes(a))).map((t) => t.id);
}

/** The default team's id (where new tickets land), or null if it's somehow missing. */
export async function defaultTeamId(db: DbOrTx = getDb()): Promise<string | null> {
  const [row] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.isDefault, true), isNull(teams.archivedAt))).limit(1);
  return row?.id ?? null;
}

/** Every team (archived included) as id → parent, for condition roll-up. */
export async function teamTree(db: DbOrTx = getDb()): Promise<{ id: string; name: string; parentId: string | null; archived: boolean; position: number }[]> {
  const rows = await db.select({ id: teams.id, name: teams.name, parentId: teams.parentId, archivedAt: teams.archivedAt, position: teams.position }).from(teams);
  return rows.map((r) => ({ id: r.id, name: r.name, parentId: r.parentId, archived: r.archivedAt !== null, position: r.position }));
}

/** Every department in tree order with its label, for the condition catalog (roll-up and pickers). */
export async function loadTeamNodes(db: DbOrTx = getDb()): Promise<TeamNode[]> {
  const rows = await db.select({ id: teams.id, name: teams.name, parentId: teams.parentId, position: teams.position, archivedAt: teams.archivedAt }).from(teams);
  return inTreeOrder(rows).map((t) => ({ id: t.id, parentId: t.parentId, label: t.label, archived: t.archivedAt !== null }));
}

/** Leads of a team (SLA escalations). */
export async function teamLeadIds(teamId: string, db: DbOrTx = getDb()): Promise<string[]> {
  const rows = await db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.role, "lead")));
  return rows.map((r) => r.userId);
}

/** Puts a new agent or admin in these teams (or the default team when none are given). For users.invite. */
export async function joinTeams(tx: DbOrTx, actor: Actor, userId: string, teamIds: readonly string[] | undefined): Promise<void> {
  const wanted = teamIds && teamIds.length ? [...new Set(teamIds)] : [await defaultTeamId(tx)].filter((id): id is string => !!id);
  if (wanted.length === 0) return;
  const found = await tx.select({ id: teams.id }).from(teams).where(and(inArray(teams.id, wanted), isNull(teams.archivedAt)));
  if (found.length !== wanted.length) throw new ValidationFailed({ teamIds: "Pick departments that exist and aren't archived" });
  await tx.insert(teamMembers).values(wanted.map((teamId) => ({ teamId, userId }))).onConflictDoNothing();
  await writeAdminEvent(tx, actor, { type: "team_members_added", entity: "team", entityId: null, newValue: { userId, teamIds: wanted } });
}

async function loadRow(db: DbOrTx, id: string): Promise<TeamRow> {
  const [row] = await db.select().from(teams).where(eq(teams.id, id)).limit(1);
  if (!row) throw new NotFound("There's no department with this id");
  return row;
}

/** Team names are unique among the active teams under the same parent. */
async function assertNameFree(db: DbOrTx, name: string, parentId: string | null, exceptId?: string) {
  const [clash] = await db
    .select({ id: teams.id })
    .from(teams)
    .where(
      and(
        sql`lower(${teams.name}) = lower(${name})`,
        parentId ? eq(teams.parentId, parentId) : isNull(teams.parentId),
        isNull(teams.archivedAt),
        exceptId ? ne(teams.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  if (clash) throw new ValidationFailed({ name: `There's already a department called "${name}" there` });
}

async function assertPlacement(db: DbOrTx, id: string | null, parentId: string | null) {
  if (parentId) {
    const parent = await loadRow(db, parentId).catch(() => null);
    if (!parent) throw new ValidationFailed({ parentId: "That parent department doesn't exist" });
    if (parent.archivedAt) throw new ValidationFailed({ parentId: "That parent department is archived" });
  }
  const nodes = await db.select({ id: teams.id, parentId: teams.parentId }).from(teams);
  const problem = checkPlacement(id, parentId, nodes);
  if (problem) throw new ValidationFailed({ parentId: problem });
}

/** Serialises tree changes so two admins can't build a loop or an over-deep tree at the same moment. */
async function lockTree(tx: Tx) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('unseat.teams.tree'))`);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** The team tree in display order, with labels like "IT › Network". */
export async function listTeams(actor: Actor, input: z.input<typeof ListTeamsInput> = {}): Promise<TeamDto[]> {
  assertCan(actor, "ticket.read");
  const { includeArchived } = parseInput(ListTeamsInput, input);
  const db = getDb();
  const [rows, counts] = await Promise.all([
    db.select().from(teams),
    db.select({ teamId: teamMembers.teamId, n: count() }).from(teamMembers).groupBy(teamMembers.teamId),
  ]);
  const members = new Map(counts.map((c) => [c.teamId, Number(c.n)]));
  return inTreeOrder(rows)
    .filter((t) => includeArchived || t.archivedAt === null)
    .map((t) => ({
      id: t.id,
      name: t.name,
      parentId: t.parentId,
      depth: t.depth,
      label: t.label,
      isDefault: t.isDefault,
      archived: t.archivedAt !== null,
      position: t.position,
      memberCount: members.get(t.id) ?? 0,
    }));
}

export async function getTeam(actor: Actor, input: z.input<typeof Id>): Promise<TeamDetailDto> {
  assertCan(actor, "ticket.read");
  const { id } = parseInput(Id, input);
  const all = await listTeams(actor, { includeArchived: true });
  const team = all.find((t) => t.id === id);
  if (!team) throw new NotFound("There's no department with this id");
  const members = await getDb()
    .select({ userId: users.id, name: users.name, email: users.email, role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(eq(teamMembers.teamId, id))
    .orderBy(asc(users.name));
  return { ...team, members };
}

/** Everyone in every department, keyed by team id (the settings page), in one query. */
export async function membersByTeam(actor: Actor): Promise<Record<string, TeamMemberDto[]>> {
  assertCan(actor, "ticket.read");
  const rows = await getDb()
    .select({ teamId: teamMembers.teamId, userId: users.id, name: users.name, email: users.email, role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .orderBy(asc(users.name));
  const out: Record<string, TeamMemberDto[]> = {};
  for (const { teamId, ...member } of rows) (out[teamId] ??= []).push(member);
  return out;
}

/** The teams one user is in (for "Your teams" and the invite and user screens). */
export async function teamsOfUser(actor: Actor, input: { userId: string }): Promise<(TeamDto & { role: TeamRole })[]> {
  assertCan(actor, "ticket.read");
  const userId = z.uuid().parse(input.userId);
  const rows = await getDb().select({ teamId: teamMembers.teamId, role: teamMembers.role }).from(teamMembers).where(eq(teamMembers.userId, userId));
  const roles = new Map(rows.map((r) => [r.teamId, r.role]));
  return (await listTeams(actor, { includeArchived: true })).filter((t) => roles.has(t.id)).map((t) => ({ ...t, role: roles.get(t.id)! }));
}

// ---------------------------------------------------------------------------
// Changing teams
// ---------------------------------------------------------------------------

export async function createTeam(actor: Actor, input: z.input<typeof CreateTeamInput>): Promise<TeamDetailDto> {
  assertCan(actor, "teams.manage");
  const { name, parentId = null } = parseInput(CreateTeamInput, input);
  const id = await getDb().transaction(async (tx) => {
    await lockTree(tx);
    await assertPlacement(tx, null, parentId ?? null);
    await assertNameFree(tx, name, parentId ?? null);
    const [{ next }] = await tx
      .select({ next: sql<number>`coalesce(max(${teams.position}), -1)::int + 1` })
      .from(teams)
      .where(parentId ? eq(teams.parentId, parentId) : isNull(teams.parentId));
    const [row] = await tx.insert(teams).values({ name, parentId: parentId ?? null, position: next }).returning({ id: teams.id });
    await writeAdminEvent(tx, actor, { type: "team_created", entity: "team", entityId: row.id, newValue: { name, parentId: parentId ?? null } });
    return row.id;
  });
  return getTeam(actor, { id });
}

/** Rename a team, or move it under another team (or to the top). */
export async function updateTeam(actor: Actor, input: z.input<typeof UpdateTeamInput>): Promise<TeamDetailDto> {
  assertCan(actor, "teams.manage");
  const data = parseInput(UpdateTeamInput, input);
  await getDb().transaction(async (tx) => {
    await lockTree(tx);
    const before = await loadRow(tx, data.id);
    const parentId = data.parentId === undefined ? before.parentId : data.parentId;
    const name = data.name ?? before.name;
    if (parentId !== before.parentId) await assertPlacement(tx, before.id, parentId);
    if (!before.archivedAt && (name.toLowerCase() !== before.name.toLowerCase() || parentId !== before.parentId)) {
      await assertNameFree(tx, name, parentId, before.id);
    }
    if (name === before.name && parentId === before.parentId) return;
    await tx.update(teams).set({ name, parentId }).where(eq(teams.id, before.id));
    await writeAdminEvent(tx, actor, {
      type: "team_updated",
      entity: "team",
      entityId: before.id,
      oldValue: { name: before.name, parentId: before.parentId },
      newValue: { name, parentId },
    });
  });
  return getTeam(actor, { id: data.id });
}

/** Make this the team new tickets land in. */
export async function setDefaultTeam(actor: Actor, input: z.input<typeof Id>): Promise<TeamDetailDto> {
  assertCan(actor, "teams.manage");
  const { id } = parseInput(Id, input);
  await getDb().transaction(async (tx) => {
    await lockTree(tx);
    const team = await loadRow(tx, id);
    if (team.archivedAt) throw new Conflict("An archived department can't be the default. Restore it first.");
    if (team.isDefault) return;
    const [previous] = await tx.select({ id: teams.id }).from(teams).where(eq(teams.isDefault, true));
    // Clear first: the unique index allows one default at a time.
    await tx.update(teams).set({ isDefault: false }).where(eq(teams.isDefault, true));
    await tx.update(teams).set({ isDefault: true }).where(eq(teams.id, id));
    await writeAdminEvent(tx, actor, { type: "team_default_changed", entity: "team", entityId: id, oldValue: { defaultTeamId: previous?.id ?? null }, newValue: { defaultTeamId: id } });
  });
  return getTeam(actor, { id });
}

/**
 * Archive a team: it stays on old tickets and reports but can't be picked.
 * Only when it has no open tickets and no active sub-teams, and never the
 * default team.
 */
export async function archiveTeam(actor: Actor, input: z.input<typeof Id>): Promise<TeamDetailDto> {
  assertCan(actor, "teams.manage");
  const { id } = parseInput(Id, input);
  await getDb().transaction(async (tx) => {
    await lockTree(tx);
    const team = await loadRow(tx, id);
    if (team.archivedAt) return;
    if (team.isDefault) throw new Conflict("The default department can't be archived. Make another department the default first.");
    const [{ kids }] = await tx.select({ kids: count() }).from(teams).where(and(eq(teams.parentId, id), isNull(teams.archivedAt)));
    if (Number(kids) > 0) throw new Conflict("Archive or move its sub-departments first.");
    const [{ open }] = await tx
      .select({ open: count() })
      .from(tickets)
      .where(and(eq(tickets.teamId, id), notInArray(tickets.status, ["resolved", "closed"])));
    if (Number(open) > 0) throw new Conflict(`It still has ${open} open ticket${Number(open) === 1 ? "" : "s"}. Move or resolve them first.`);
    await tx.update(teams).set({ archivedAt: new Date() }).where(eq(teams.id, id));
    await writeAdminEvent(tx, actor, { type: "team_archived", entity: "team", entityId: id, meta: { name: team.name } });
  });
  return getTeam(actor, { id });
}

/** Bring an archived team back, if its parent is active and its name is still free there. */
export async function restoreTeam(actor: Actor, input: z.input<typeof Id>): Promise<TeamDetailDto> {
  assertCan(actor, "teams.manage");
  const { id } = parseInput(Id, input);
  await getDb().transaction(async (tx) => {
    await lockTree(tx);
    const team = await loadRow(tx, id);
    if (!team.archivedAt) return;
    if (team.parentId) {
      const parent = await loadRow(tx, team.parentId);
      if (parent.archivedAt) throw new Conflict(`Restore ${parent.name} first.`);
    }
    await assertNameFree(tx, team.name, team.parentId, team.id);
    await tx.update(teams).set({ archivedAt: null }).where(eq(teams.id, id));
    await writeAdminEvent(tx, actor, { type: "team_restored", entity: "team", entityId: id, meta: { name: team.name } });
  });
  return getTeam(actor, { id });
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

async function assertStaff(db: DbOrTx, userId: string) {
  const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new NotFound("User not found");
  if (user.role === "requester") throw new ValidationFailed({ userId: "Only agents and admins can be in a department" });
}

export async function addMember(actor: Actor, input: z.input<typeof AddMemberInput>): Promise<TeamDetailDto> {
  assertCan(actor, "teams.manage");
  const { teamId, userId, role } = parseInput(AddMemberInput, input);
  await getDb().transaction(async (tx) => {
    const team = await loadRow(tx, teamId);
    if (team.archivedAt) throw new Conflict("You can't add people to an archived department.");
    await assertStaff(tx, userId);
    const inserted = await tx.insert(teamMembers).values({ teamId, userId, role }).onConflictDoNothing().returning({ userId: teamMembers.userId });
    if (inserted.length) await writeAdminEvent(tx, actor, { type: "team_member_added", entity: "team", entityId: teamId, newValue: { userId, role } });
  });
  return getTeam(actor, { id: teamId });
}

export async function removeMember(actor: Actor, input: z.input<typeof MemberInput>): Promise<TeamDetailDto> {
  assertCan(actor, "teams.manage");
  const { teamId, userId } = parseInput(MemberInput, input);
  await getDb().transaction(async (tx) => {
    await loadRow(tx, teamId);
    const removed = await tx
      .delete(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
      .returning({ role: teamMembers.role });
    if (removed.length) await writeAdminEvent(tx, actor, { type: "team_member_removed", entity: "team", entityId: teamId, oldValue: { userId, role: removed[0].role } });
  });
  return getTeam(actor, { id: teamId });
}

/** Make someone the team's lead (they get its SLA escalations), or a plain member again. */
export async function setMemberRole(actor: Actor, input: z.input<typeof SetMemberRoleInput>): Promise<TeamDetailDto> {
  assertCan(actor, "teams.manage");
  const { teamId, userId, role } = parseInput(SetMemberRoleInput, input);
  await getDb().transaction(async (tx) => {
    const [before] = await tx.select({ role: teamMembers.role }).from(teamMembers).where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
    if (!before) throw new NotFound("They aren't in this department");
    if (before.role === role) return;
    await tx.update(teamMembers).set({ role }).where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
    await writeAdminEvent(tx, actor, { type: "team_member_role_changed", entity: "team", entityId: teamId, oldValue: { userId, role: before.role }, newValue: { userId, role } });
  });
  return getTeam(actor, { id: teamId });
}

/** Set exactly which teams someone is in (the user screen). */
export async function setUserTeams(actor: Actor, input: z.input<typeof SetUserTeamsInput>): Promise<(TeamDto & { role: TeamRole })[]> {
  assertCan(actor, "teams.manage");
  const { userId, teamIds } = parseInput(SetUserTeamsInput, input);
  const wanted = [...new Set(teamIds)];
  await getDb().transaction(async (tx) => {
    await assertStaff(tx, userId);
    const current = await teamIdsOfUser(userId, tx);
    const adding = wanted.filter((id) => !current.includes(id));
    const removing = current.filter((id) => !wanted.includes(id));
    if (adding.length) {
      const found = await tx.select({ id: teams.id }).from(teams).where(and(inArray(teams.id, adding), isNull(teams.archivedAt)));
      if (found.length !== adding.length) throw new ValidationFailed({ teamIds: "Pick departments that exist and aren't archived" });
      await tx.insert(teamMembers).values(adding.map((teamId) => ({ teamId, userId })));
    }
    if (removing.length) await tx.delete(teamMembers).where(and(eq(teamMembers.userId, userId), inArray(teamMembers.teamId, removing)));
    if (adding.length || removing.length) {
      await writeAdminEvent(tx, actor, { type: "user_teams_changed", entity: "team", entityId: null, oldValue: { userId, teamIds: current }, newValue: { userId, teamIds: wanted } });
    }
  });
  return teamsOfUser(actor, { userId });
}
