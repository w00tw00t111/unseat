// User service: agents, admins and requesters.
//
// Sign-up is invite-only: an admin invites agents and admins here; the first
// admin is created by /setup (lib/services/setup.ts). Requesters are created
// by email intake and never sign in. Every change is written to admin_events.

import "server-only";
import { and, asc, count, eq, gt, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { CREDENTIAL_PROVIDER, getAuth, hashPassword, verifyPassword } from "@/lib/auth/auth";
import { canSendAuthEmail } from "@/lib/auth/auth-email";
import { assertCan } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import { accounts, sessions, teamMembers, users } from "@/lib/db/schema";
import { USER_ROLES } from "@/lib/db/schema/enums";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { writeAdminEvent } from "@/lib/settings";
import { PageInput, parseInput, type Page } from "./shared";
import { joinTeams, teamIdsOfUser } from "./teams";

type Role = (typeof USER_ROLES)[number];

export type UserDto = {
  id: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
};

/** Passwords: long enough to resist guessing, short enough to hash quickly. */
export const PasswordSchema = z.string().min(10, "Use at least 10 characters.").max(128, "Use at most 128 characters.");

export const ListUsersInput = PageInput.extend({
  /** Leave out to list staff (admins and agents); requesters can be many thousands. */
  role: z.enum(USER_ROLES).optional(),
});

// Sign-up is invite-only: admins invite agents and admins.
export const InviteUserInput = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.")),
  name: z.string().trim().min(1, "Enter a name.").max(200),
  role: z.enum(["admin", "agent"]),
  /** Optional: lets them sign in with a password when email isn't set up. */
  temporaryPassword: PasswordSchema.optional(),
  /** Teams to join. Left out: the default team, so they can see tickets straight away. */
  teamIds: z.array(z.uuid()).max(100).optional(),
});

export const ChangeRoleInput = z.object({
  userId: z.uuid(),
  role: z.enum(USER_ROLES),
});

export const SetPasswordInput = z.object({
  /** Required when the account already has a password. */
  currentPassword: z.string().max(128).optional(),
  newPassword: PasswordSchema,
});

export type InviteResult = {
  user: UserDto;
  /** What happened to the invitation email. */
  inviteEmail: "sent" | "not_configured" | "failed";
};

const userColumns = { id: users.id, name: users.name, email: users.email, role: users.role, createdAt: users.createdAt };

function toDto(row: { id: string; name: string; email: string; role: Role; createdAt: Date }): UserDto {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

// Cursors are opaque to callers: "<created_at>|<id>" in base64url, so the
// next page starts exactly after the last row even when timestamps tie.
function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString("base64url");
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const createdAt = new Date(iso ?? "");
  if (!id || Number.isNaN(createdAt.getTime())) throw new ValidationFailed({ cursor: "Invalid cursor" });
  return { createdAt, id };
}

export async function list(actor: Actor, input: z.input<typeof ListUsersInput>): Promise<Page<UserDto>> {
  assertCan(actor, "users.manage");
  const { cursor, limit, role } = parseInput(ListUsersInput, input);

  const conditions = [role ? eq(users.role, role) : inArray(users.role, ["admin", "agent"])];
  if (cursor) {
    const after = decodeCursor(cursor);
    conditions.push(
      or(gt(users.createdAt, after.createdAt), and(eq(users.createdAt, after.createdAt), gt(users.id, after.id)))!,
    );
  }

  const rows = await getDb()
    .select(userColumns)
    .from(users)
    .where(and(...conditions))
    .orderBy(asc(users.createdAt), asc(users.id))
    .limit(limit + 1);

  const items = rows.slice(0, limit);
  return {
    items: items.map(toDto),
    nextCursor: rows.length > limit ? encodeCursor(items[items.length - 1]) : null,
  };
}

/**
 * People a ticket can be assigned to: every admin and agent. Gated by
 * ticket.update (not users.manage) so agents, workflows and the AI can pick
 * an assignee.
 */
export async function listAssignable(actor: Actor): Promise<{ id: string; name: string; email: string }[]> {
  assertCan(actor, "ticket.update");
  return getDb()
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(inArray(users.role, ["admin", "agent"]))
    .orderBy(asc(users.name));
}

/** The signed-in user's own profile, plus whether they have a password yet. */
export async function me(actor: Actor): Promise<UserDto & { hasPassword: boolean }> {
  if (actor.type !== "user" || !actor.id) throw new Forbidden("Only signed-in users have a profile");
  const db = getDb();
  const rows = await db.select(userColumns).from(users).where(eq(users.id, actor.id)).limit(1);
  if (!rows[0]) throw new NotFound("User not found");
  return { ...toDto(rows[0]), hasPassword: (await findPasswordHash(db, actor.id)) !== null };
}

async function findPasswordHash(db: Pick<Db, "select">, userId: string): Promise<string | null> {
  const rows = await db
    .select({ password: accounts.password })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, CREDENTIAL_PROVIDER)))
    .limit(1);
  return rows[0]?.password ?? null;
}

/**
 * Creates or replaces the password sign-in for a user. Better Auth stores it
 * as an account row with provider "credential" and the user id as account id.
 */
export async function savePasswordHash(db: Pick<Db, "select" | "insert" | "update">, userId: string, hash: string) {
  const existing = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, CREDENTIAL_PROVIDER)))
    .limit(1);
  if (existing[0]) {
    await db.update(accounts).set({ password: hash }).where(eq(accounts.id, existing[0].id));
  } else {
    await db.insert(accounts).values({ userId, accountId: userId, providerId: CREDENTIAL_PROVIDER, password: hash });
  }
}

export async function invite(actor: Actor, input: z.input<typeof InviteUserInput>): Promise<InviteResult> {
  assertCan(actor, "users.manage");
  const data = parseInput(InviteUserInput, input);
  const db = getDb();
  // Hash outside the transaction: it's deliberately slow.
  const passwordHash = data.temporaryPassword ? await hashPassword(data.temporaryPassword) : null;

  const user = await db.transaction(async (tx) => {
    const existing = await tx.select(userColumns).from(users).where(eq(users.email, data.email)).limit(1);
    let row = existing[0];
    if (row && row.role !== "requester") throw new Conflict(`${data.email} already has access as ${row.role}`);

    if (row) {
      // Someone who emailed the helpdesk before is now joining the team.
      [row] = await tx.update(users).set({ role: data.role, name: data.name }).where(eq(users.id, row.id)).returning(userColumns);
    } else {
      [row] = await tx.insert(users).values({ email: data.email, name: data.name, role: data.role }).returning(userColumns);
    }
    if (passwordHash) await savePasswordHash(tx, row.id, passwordHash);
    await joinTeams(tx, actor, row.id, data.teamIds);

    await writeAdminEvent(tx, actor, {
      type: "user_invited",
      entity: "user",
      entityId: row.id,
      oldValue: existing[0] ? { role: existing[0].role } : null,
      newValue: { email: row.email, name: row.name, role: row.role },
      meta: { temporaryPassword: Boolean(passwordHash) },
    });
    return row;
  });

  return { user: toDto(user), inviteEmail: await sendInvite(actor, user.email) };
}

/** Sends a magic-link invitation. Never throws: the user exists either way. */
async function sendInvite(actor: Actor, email: string): Promise<InviteResult["inviteEmail"]> {
  if (!canSendAuthEmail()) return "not_configured";
  try {
    let invitedBy = "An admin";
    if (actor.id) {
      const rows = await getDb().select({ name: users.name }).from(users).where(eq(users.id, actor.id)).limit(1);
      invitedBy = rows[0]?.name ?? invitedBy;
    }
    const auth = await getAuth();
    // Server-side call, so no browser request: Better Auth builds the link
    // from APP_URL (or the Vercel URL). The metadata switches the email copy.
    await auth.api.signInMagicLink({
      body: { email, callbackURL: "/account?welcome=1", errorCallbackURL: "/login", metadata: { invitedBy } },
      headers: new Headers(),
    });
    return "sent";
  } catch (err) {
    console.error("users.invite: invitation email failed", err);
    return "failed";
  }
}

export async function changeRole(actor: Actor, input: z.input<typeof ChangeRoleInput>): Promise<UserDto> {
  assertCan(actor, "users.manage");
  const { userId, role } = parseInput(ChangeRoleInput, input);

  return getDb().transaction(async (tx) => {
    // Lock the admin rows so two admins demoting each other at the same
    // moment can't leave the install with no admin at all.
    await tx.execute(sql`select id from users where role = 'admin' for update`);
    const rows = await tx.select(userColumns).from(users).where(eq(users.id, userId)).limit(1);
    const before = rows[0];
    if (!before) throw new NotFound("User not found");
    if (before.role === role) return toDto(before);

    if (before.role === "admin") {
      const [{ admins }] = await tx.select({ admins: count() }).from(users).where(eq(users.role, "admin"));
      if (admins <= 1) throw new Conflict("This is the only admin. Make someone else an admin first.");
    }

    const [after] = await tx.update(users).set({ role }).where(eq(users.id, userId)).returning(userColumns);
    // A requester joining the staff starts in the default team, or they'd see no tickets at all.
    if (before.role === "requester" && (await teamIdsOfUser(userId, tx)).length === 0) await joinTeams(tx, actor, userId, undefined);
    // Requesters aren't in teams.
    if (role === "requester") await tx.delete(teamMembers).where(eq(teamMembers.userId, userId));
    // Losing access ends every session at once, not when the cookie expires.
    if (role === "requester") await tx.delete(sessions).where(eq(sessions.userId, userId));

    await writeAdminEvent(tx, actor, {
      type: "role_changed",
      entity: "user",
      entityId: userId,
      oldValue: { role: before.role },
      newValue: { role: after.role },
    });
    return toDto(after);
  });
}

/**
 * Sets or changes the signed-in user's own password. Someone invited by
 * magic link sets their first password here, so password sign-in always works.
 */
export async function setPassword(actor: Actor, input: z.input<typeof SetPasswordInput>): Promise<{ ok: true }> {
  if (actor.type !== "user" || !actor.id) throw new Forbidden("Only signed-in users have a password");
  const data = parseInput(SetPasswordInput, input);
  const db = getDb();
  const current = await findPasswordHash(db, actor.id);
  if (current && !(data.currentPassword && (await verifyPassword(data.currentPassword, current)))) {
    throw new ValidationFailed({ currentPassword: "That isn't your current password." });
  }
  const hash = await hashPassword(data.newPassword);
  await db.transaction(async (tx) => {
    await savePasswordHash(tx, actor.id!, hash);
    // Audit the fact, never the password.
    await writeAdminEvent(tx, actor, {
      type: current ? "password_changed" : "password_set",
      entity: "user",
      entityId: actor.id,
    });
  });
  return { ok: true };
}
