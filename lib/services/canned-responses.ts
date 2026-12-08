// Canned responses: saved replies agents insert into the reply box.
//
// Who sees what:
// - "everyone" responses: every agent and admin;
// - department responses: members of that department and of every
//   department below it (an "IT" response shows to IT › Network too);
//   admins see all of them, as they see every ticket;
// - personal responses: their owner only, admins included, unless the owner
//   suggests one for sharing (admins then see it, read-only, to copy it).
//
// Who changes what (lib/auth/can.ts): anyone keeps their own personal ones
// (canned.personal.manage); only admins change shared ones
// (canned.shared.manage), and those changes go to the admin audit log.
//
// Inserting one changes no ticket, so it writes no ticket_events (Rule 6):
// the reply that gets sent is the event. render() fills the placeholders
// from a ticket the agent can see, so the preview and the inserted text are
// the same.

import "server-only";
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan, can } from "@/lib/auth/can";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import type { CannedResponseDto, RenderResult } from "@/lib/canned/view";
import { getDb } from "@/lib/db/client";
import { cannedResponsePrefs, cannedResponses, teams, tickets, users } from "@/lib/db/schema";
import { CANNED_SCOPES, CANNED_USE_FOR } from "@/lib/db/schema/enums";
import { htmlToText, sanitizeAgentHtml } from "@/lib/email/sanitize";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { writeAdminEvent } from "@/lib/settings";
import { renderTemplate } from "@/lib/workflows/template";
import type { DbOrTx } from "./messages";
import { parseInput } from "./shared";
import { ancestorsOf, inTreeOrder, teamIdsOfUser } from "./teams";
import { loadRunContext } from "./workflows";

export type { CannedResponseDto, RenderResult };

type Row = typeof cannedResponses.$inferSelect;

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const Id = z.object({ id: z.uuid() });

const Fields = {
  title: z.string().trim().min(1, "Give it a title").max(120, "Keep the title under 120 characters"),
  category: z.string().trim().max(60, "Keep the category under 60 characters").nullish(),
  shortcut: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Use letters, numbers and dashes, up to 40")
    .nullish()
    .or(z.literal("").transform(() => null)),
  bodyHtml: z.string().max(200_000, "This response is too long"),
  useFor: z.enum(CANNED_USE_FOR).default("both"),
};

export const CreateCannedInput = z.object({
  ...Fields,
  scope: z.enum(CANNED_SCOPES).default("personal"),
  teamId: z.uuid().nullish(),
});

export const UpdateCannedInput = Id.extend({
  title: Fields.title.optional(),
  category: Fields.category,
  shortcut: Fields.shortcut,
  bodyHtml: Fields.bodyHtml.optional(),
  useFor: z.enum(CANNED_USE_FOR).optional(),
});

export const ListCannedInput = z.object({ includeArchived: z.boolean().default(false) });
export const FavoriteInput = Id.extend({ favorite: z.boolean() });
export const SuggestInput = Id.extend({ suggested: z.boolean() });
export const ShareInput = Id.extend({ scope: z.enum(["everyone", "team"]), teamId: z.uuid().nullish() });
export const RenderInput = Id.extend({ number: z.number().int().positive() });


// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Only signed-in people use canned responses; the AI and keys never do. */
function personOf(actor: Actor): string {
  assertCan(actor, "canned.use");
  if (actor.type !== "user" || !actor.id) throw new Forbidden("Only people use canned responses");
  return actor.id;
}

const isAdmin = (actor: Actor) => can(actor, "canned.shared.manage");

/** The departments whose responses this person sees: their own and every one above them. */
async function visibleTeamIds(userId: string, db: DbOrTx): Promise<string[]> {
  const mine = await teamIdsOfUser(userId, db);
  if (mine.length === 0) return [];
  const all = await db.select({ id: teams.id, parentId: teams.parentId }).from(teams);
  const parents = new Map(all.map((t) => [t.id, t.parentId]));
  return [...new Set(mine.flatMap((id) => ancestorsOf(id, parents)))];
}

/** What this person may read: the where-clause behind every list and lookup. */
async function readableWhere(actor: Actor, userId: string, db: DbOrTx, opts: { suggestions: boolean }): Promise<SQL> {
  const own = and(eq(cannedResponses.scope, "personal"), eq(cannedResponses.ownerId, userId))!;
  if (isAdmin(actor)) {
    const shared = or(eq(cannedResponses.scope, "everyone"), eq(cannedResponses.scope, "team"))!;
    // Admins read others' personal responses only when suggested, and only in settings.
    return opts.suggestions ? or(shared, own, and(eq(cannedResponses.scope, "personal"), isNotNull(cannedResponses.suggestedAt)))! : or(shared, own)!;
  }
  const teamIds = await visibleTeamIds(userId, db);
  return or(
    eq(cannedResponses.scope, "everyone"),
    teamIds.length ? and(eq(cannedResponses.scope, "team"), inArray(cannedResponses.teamId, teamIds)) : undefined,
    own,
  )!;
}

function mayEdit(actor: Actor, userId: string, row: Pick<Row, "scope" | "ownerId">): boolean {
  if (row.scope === "personal") return row.ownerId === userId && can(actor, "canned.personal.manage", { createdBy: row.ownerId });
  return isAdmin(actor);
}

function assertMayEdit(actor: Actor, userId: string, row: Pick<Row, "scope" | "ownerId">): void {
  if (!mayEdit(actor, userId, row)) {
    throw new Forbidden(row.scope === "personal" ? "Only its owner can change a personal response" : "Only admins can change shared responses");
  }
}

/** The scope a new response asks for, checked: personal for anyone, shared for admins. */
async function checkScope(actor: Actor, db: DbOrTx, scope: Row["scope"], teamId: string | null | undefined): Promise<string | null> {
  if (scope === "personal") {
    assertCan(actor, "canned.personal.manage");
    return null;
  }
  assertCan(actor, "canned.shared.manage");
  if (scope === "everyone") return null;
  if (!teamId) throw new ValidationFailed({ teamId: "Pick a department" });
  const [team] = await db.select({ id: teams.id, archivedAt: teams.archivedAt }).from(teams).where(eq(teams.id, teamId));
  if (!team || team.archivedAt) throw new ValidationFailed({ teamId: "Pick an active department" });
  return team.id;
}

/**
 * Cleans the editor's HTML (Rule 9: the same allowlist as replies). Pictures
 * belong to one ticket's files, so a saved response keeps the words only.
 */
function cleanBody(bodyHtml: string): { html: string; text: string } {
  const clean = sanitizeAgentHtml(bodyHtml).html ?? "";
  const html = clean.replace(/<img\b[^>]*>/gi, "").trim();
  const text = htmlToText(html);
  if (!text.trim()) throw new ValidationFailed({ bodyHtml: "Write the response first" });
  return { html, text };
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");


/** A row the actor may read (NotFound otherwise, so private ones don't show they exist). */
async function readableRow(actor: Actor, userId: string, db: DbOrTx, id: string, opts = { suggestions: true }): Promise<Row> {
  const [row] = await db
    .select()
    .from(cannedResponses)
    .where(and(eq(cannedResponses.id, id), await readableWhere(actor, userId, db, opts)));
  if (!row) throw new NotFound("There's no canned response with this id");
  return row;
}

async function toDtos(db: DbOrTx, actor: Actor, userId: string, rows: Row[]): Promise<CannedResponseDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const ownerIds = [...new Set(rows.map((r) => r.ownerId).filter((id): id is string => Boolean(id)))];
  const [favs, allTeams, owners] = await Promise.all([
    db
      .select({ id: cannedResponsePrefs.responseId, favorite: cannedResponsePrefs.favorite, lastUsedAt: cannedResponsePrefs.lastUsedAt })
      .from(cannedResponsePrefs)
      .where(and(eq(cannedResponsePrefs.userId, userId), inArray(cannedResponsePrefs.responseId, ids))),
    db.select({ id: teams.id, name: teams.name, parentId: teams.parentId, position: teams.position }).from(teams),
    ownerIds.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ownerIds)) : Promise.resolve([]),
  ]);
  const prefs = new Map(favs.map((f) => [f.id, f]));
  const labels = new Map(inTreeOrder(allTeams).map((t) => [t.id, t.label]));
  const ownerName = new Map(owners.map((o) => [o.id, o.name]));
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    category: r.category,
    shortcut: r.shortcut,
    bodyHtml: r.bodyHtml,
    bodyText: r.bodyText,
    scope: r.scope,
    teamId: r.teamId,
    teamLabel: r.teamId ? (labels.get(r.teamId) ?? null) : null,
    useFor: r.useFor,
    useCount: r.useCount,
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    myLastUsedAt: prefs.get(r.id)?.lastUsedAt?.toISOString() ?? null,
    suggested: Boolean(r.suggestedAt),
    ownerName: r.ownerId ? (ownerName.get(r.ownerId) ?? null) : null,
    mine: r.scope === "personal" && r.ownerId === userId,
    archived: Boolean(r.archivedAt),
    favorite: prefs.get(r.id)?.favorite ?? false,
    canEdit: mayEdit(actor, userId, r),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

async function one(actor: Actor, userId: string, id: string): Promise<CannedResponseDto> {
  const db = getDb();
  const [dto] = await toDtos(db, actor, userId, [await readableRow(actor, userId, db, id)]);
  return dto;
}

/** What the audit log keeps of a shared response (never someone's personal text). */
const auditView = (r: Pick<Row, "title" | "category" | "shortcut" | "scope" | "teamId" | "useFor">) => ({
  title: r.title,
  category: r.category,
  shortcut: r.shortcut,
  scope: r.scope,
  teamId: r.teamId,
  useFor: r.useFor,
});

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** The picker's list: every active response this person may insert. */
export async function listForPicker(actor: Actor): Promise<CannedResponseDto[]> {
  const userId = personOf(actor);
  const db = getDb();
  const rows = await db
    .select()
    .from(cannedResponses)
    .where(and(isNull(cannedResponses.archivedAt), await readableWhere(actor, userId, db, { suggestions: false })))
    .orderBy(cannedResponses.title);
  return toDtos(db, actor, userId, rows);
}

/** The settings page's list: the same, plus archived ones and (for admins) suggestions. */
export async function listForSettings(actor: Actor, input: z.input<typeof ListCannedInput> = {}): Promise<CannedResponseDto[]> {
  const userId = personOf(actor);
  const { includeArchived } = parseInput(ListCannedInput, input);
  const db = getDb();
  const rows = await db
    .select()
    .from(cannedResponses)
    .where(and(includeArchived ? undefined : isNull(cannedResponses.archivedAt), await readableWhere(actor, userId, db, { suggestions: true })))
    .orderBy(cannedResponses.title);
  return toDtos(db, actor, userId, rows);
}

export async function getCanned(actor: Actor, input: z.input<typeof Id>): Promise<CannedResponseDto> {
  const userId = personOf(actor);
  const { id } = parseInput(Id, input);
  return one(actor, userId, id);
}

/**
 * The response with this ticket's values filled in. The ticket must be one
 * the person can see; values are HTML-escaped, so a subject like
 * "<b>help</b>" stays text.
 */
export async function render(actor: Actor, input: z.input<typeof RenderInput>): Promise<RenderResult> {
  const userId = personOf(actor);
  const { id, number } = parseInput(RenderInput, input);
  const db = getDb();
  const row = await readableRow(actor, userId, db, id, { suggestions: false });
  const [ticket] = await db
    .select({ id: tickets.id, teamId: tickets.teamId, assigneeId: tickets.assigneeId, confidential: tickets.confidential, requesterId: tickets.requesterId })
    .from(tickets)
    .where(eq(tickets.number, number));
  const missingTicket = `Ticket #${number} not found`;
  if (!ticket) throw new NotFound(missingTicket);
  await assertTicketVisible(actor, ticket, db, missingTicket);

  const [{ template }, [me]] = await Promise.all([
    loadRunContext(ticket.id, db),
    db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)),
  ]);
  const name = me?.name ?? "";
  const missing = new Set<string>();
  const html = renderTemplate(
    row.bodyHtml,
    { ...template, agent: { name, first_name: name.trim().split(/\s+/)[0] ?? "", email: me?.email ?? "" } },
    { escape: escapeHtml, onMissing: (p) => missing.add(p) },
  );
  return { html, missing: [...missing] };
}

// ---------------------------------------------------------------------------
// Changing responses
// ---------------------------------------------------------------------------

export async function createCanned(actor: Actor, input: z.input<typeof CreateCannedInput>): Promise<CannedResponseDto> {
  const userId = personOf(actor);
  const data = parseInput(CreateCannedInput, input);
  const db = getDb();
  const teamId = await checkScope(actor, db, data.scope, data.teamId);
  const body = cleanBody(data.bodyHtml);
  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(cannedResponses)
      .values({
        title: data.title,
        category: data.category || null,
        shortcut: data.shortcut ?? null,
        bodyHtml: body.html,
        bodyText: body.text,
        scope: data.scope,
        teamId,
        ownerId: data.scope === "personal" ? userId : null,
        createdBy: userId,
        useFor: data.useFor,
      })
      .returning();
    if (row.scope !== "personal") {
      await writeAdminEvent(tx, actor, { type: "canned_response_created", entity: "canned_response", entityId: row.id, newValue: auditView(row) });
    }
    return row.id;
  });
  return one(actor, userId, id);
}

/** Change the title, category, shortcut, text or where it applies. Scope changes go through share(). */
export async function updateCanned(actor: Actor, input: z.input<typeof UpdateCannedInput>): Promise<CannedResponseDto> {
  const userId = personOf(actor);
  const data = parseInput(UpdateCannedInput, input);
  const db = getDb();
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(cannedResponses).where(eq(cannedResponses.id, data.id)).for("update");
    // Someone else's personal response reads as missing, not forbidden.
    if (!before || (before.scope === "personal" && before.ownerId !== userId && !before.suggestedAt)) throw new NotFound("There's no canned response with this id");
    assertMayEdit(actor, userId, before);
    if (before.archivedAt) throw new Conflict("This response is archived. Restore it before editing.");
    const body = data.bodyHtml === undefined ? null : cleanBody(data.bodyHtml);
    const patch = {
      title: data.title ?? before.title,
      category: data.category === undefined ? before.category : data.category || null,
      shortcut: data.shortcut === undefined ? before.shortcut : data.shortcut,
      useFor: data.useFor ?? before.useFor,
      bodyHtml: body?.html ?? before.bodyHtml,
      bodyText: body?.text ?? before.bodyText,
    };
    const changed = (Object.keys(patch) as (keyof typeof patch)[]).some((k) => patch[k] !== before[k]);
    if (!changed) return;
    await tx.update(cannedResponses).set(patch).where(eq(cannedResponses.id, before.id));
    if (before.scope !== "personal") {
      await writeAdminEvent(tx, actor, {
        type: "canned_response_updated",
        entity: "canned_response",
        entityId: before.id,
        oldValue: auditView(before),
        newValue: { ...auditView({ ...before, ...patch }), textChanged: patch.bodyHtml !== before.bodyHtml },
      });
    }
  });
  return one(actor, userId, data.id);
}

async function setArchived(actor: Actor, input: z.input<typeof Id>, archived: boolean): Promise<CannedResponseDto> {
  const userId = personOf(actor);
  const { id } = parseInput(Id, input);
  const db = getDb();
  await db.transaction(async (tx) => {
    const row = await readableRow(actor, userId, tx, id);
    assertMayEdit(actor, userId, row);
    if (Boolean(row.archivedAt) === archived) return;
    await tx.update(cannedResponses).set({ archivedAt: archived ? new Date() : null }).where(eq(cannedResponses.id, id));
    if (row.scope !== "personal") {
      await writeAdminEvent(tx, actor, {
        type: archived ? "canned_response_archived" : "canned_response_restored",
        entity: "canned_response",
        entityId: id,
        meta: { title: row.title },
      });
    }
  });
  return one(actor, userId, id);
}

/** No longer offered in the picker. Kept, so it can be restored. */
export const archiveCanned = (actor: Actor, input: z.input<typeof Id>) => setArchived(actor, input, true);
export const restoreCanned = (actor: Actor, input: z.input<typeof Id>) => setArchived(actor, input, false);

/** Star or unstar a response for yourself (stars sort first in your picker). */
export async function setFavorite(actor: Actor, input: z.input<typeof FavoriteInput>): Promise<CannedResponseDto> {
  const userId = personOf(actor);
  const { id, favorite } = parseInput(FavoriteInput, input);
  const db = getDb();
  await readableRow(actor, userId, db, id, { suggestions: false });
  await db
    .insert(cannedResponsePrefs)
    .values({ userId, responseId: id, favorite })
    .onConflictDoUpdate({ target: [cannedResponsePrefs.userId, cannedResponsePrefs.responseId], set: { favorite } });
  return one(actor, userId, id);
}

/** Ask admins to share one of your personal responses (or take the request back). */
export async function suggest(actor: Actor, input: z.input<typeof SuggestInput>): Promise<CannedResponseDto> {
  const userId = personOf(actor);
  const { id, suggested } = parseInput(SuggestInput, input);
  const db = getDb();
  const row = await readableRow(actor, userId, db, id);
  if (row.scope !== "personal" || row.ownerId !== userId) throw new Conflict("Only your own personal responses can be suggested");
  await db.update(cannedResponses).set({ suggestedAt: suggested ? new Date() : null }).where(eq(cannedResponses.id, id));
  return one(actor, userId, id);
}

/**
 * Copy a response to everyone or a department (admins). The original stays
 * as it was, so its owner keeps their personal copy; a suggestion is cleared
 * once it's been shared.
 */
export async function share(actor: Actor, input: z.input<typeof ShareInput>): Promise<CannedResponseDto> {
  const userId = personOf(actor);
  const data = parseInput(ShareInput, input);
  const db = getDb();
  const source = await readableRow(actor, userId, db, data.id);
  const teamId = await checkScope(actor, db, data.scope, data.teamId);
  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(cannedResponses)
      .values({
        title: source.title,
        category: source.category,
        shortcut: source.shortcut,
        bodyHtml: source.bodyHtml,
        bodyText: source.bodyText,
        scope: data.scope,
        teamId,
        ownerId: null,
        createdBy: userId,
        useFor: source.useFor,
      })
      .returning();
    if (source.suggestedAt) await tx.update(cannedResponses).set({ suggestedAt: null }).where(eq(cannedResponses.id, source.id));
    await writeAdminEvent(tx, actor, {
      type: "canned_response_created",
      entity: "canned_response",
      entityId: row.id,
      newValue: auditView(row),
      meta: { copiedFrom: source.id },
    });
    return row.id;
  });
  return one(actor, userId, id);
}

/** Count one use (the picker calls this after inserting), for "Recent" and the settings page. */
export async function recordUse(actor: Actor, input: z.input<typeof Id>): Promise<void> {
  const userId = personOf(actor);
  const { id } = parseInput(Id, input);
  const db = getDb();
  await readableRow(actor, userId, db, id, { suggestions: false });
  await db.transaction(async (tx) => {
    // Using it isn't editing it: updated_at stays as it was.
    await tx
      .update(cannedResponses)
      .set({ useCount: sql`${cannedResponses.useCount} + 1`, lastUsedAt: sql`now()`, updatedAt: sql`${cannedResponses.updatedAt}` })
      .where(eq(cannedResponses.id, id));
    await tx
      .insert(cannedResponsePrefs)
      .values({ userId, responseId: id, lastUsedAt: sql`now()` })
      .onConflictDoUpdate({ target: [cannedResponsePrefs.userId, cannedResponsePrefs.responseId], set: { lastUsedAt: sql`now()` } });
  });
}

