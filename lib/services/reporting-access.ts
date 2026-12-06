// Reporting access service: the read-only Postgres role Power BI logs in as
// (Settings, Reporting). Admins only.
//
// - One role per database, `unseat_reporting_<db>` (lib/reporting/role.ts),
//   so on a server hosting several Unseat databases no login reads two.
// - The password is generated here, shown once, and never stored. Postgres
//   gets only its SCRAM verifier (lib/reporting/scram.ts), so the secret
//   never appears in server statement logs either.
// - Role statements can't take bind parameters. Every statement is built from
//   a checked role name, a quoted database name, a verifier that matched the
//   strict SCRAM pattern, or an ISO date we made ourselves.
// - Whether personal data is shared is read from Postgres (the grant itself),
//   so a role set up by hand still shows the truth.
// - Every action writes admin_events (entity "reporting_access"), never the password.
//
// The shared pre-v1.4 role is handled in reporting-access-legacy.ts.

import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { Conflict, NotFound } from "@/lib/errors";
import { connectionDetails, type ConnectionDetails } from "@/lib/reporting/connection";
import {
  REPORTING_PII_SCHEMA,
  fallbackSql as buildFallbackSql,
  grantBaseSql,
  grantPiiSql,
  quoteIdent,
  revokeAllSql,
  revokePiiSql,
  safetyRailsSql,
} from "@/lib/reporting/role";
import { generateReportingPassword, isScramVerifier, scramVerifier } from "@/lib/reporting/scram";
import { getSetting, getSettings, setSetting, writeAdminEvent } from "@/lib/settings";
import {
  currentDatabase,
  readRole,
  resolveRole,
  rethrowPrivilegeError,
  rows,
  runAll,
  toIso,
  type RoleOptions,
} from "./reporting-access-db";
import { readLegacyRole, type LegacyRoleStatus } from "./reporting-access-legacy";
import { ensureReportingViews } from "./reporting-views";
import { parseInput } from "./shared";

export type { RoleOptions } from "./reporting-access-db";

export const RotateInput = z.object({
  /** Sets Postgres "valid until" 90 days out; off means the password never expires. */
  expiresIn90Days: z.boolean().default(false),
});
export const SetPiiSharedInput = z.object({ shared: z.boolean() });

export type ReportingStatus = {
  /** This database's reporting role, `unseat_reporting_<db>`. */
  roleName: string;
  roleExists: boolean;
  piiShared: boolean;
  /** When Unseat created the role / last set its password (null for a role made by hand). */
  createdAt: string | null;
  rotatedAt: string | null;
  /** When the password stops working, from Postgres. */
  expiresAt: string | null;
  /** Whether the app's own database user may create and drop roles. */
  canManageRoles: boolean;
  /** The shared pre-v1.4 `unseat_reporting` role, when it can still read this database. */
  legacy: LegacyRoleStatus | null;
  /**
   * Whether the app can rebuild the generated reporting views. When it can't
   * (someone else owns them), `fixSql` hands them back to the app's role.
   */
  views: { ownerOk: boolean; fixSql: string | null };
  connection: ConnectionDetails | null;
  /** The reporting_pii views that sharing personal data makes readable, by name. */
  piiViews: string[];
  /** The helpdesk time zone (Settings, General), for showing the dates above. */
  timezone: string;
};

/** Returned by create and rotate. The only time the password leaves the server. */
export type NewCredentials = { roleName: string; password: string; expiresAt: string | null };

const PASSWORD_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

/** The password clause, from a verifier that passed the strict pattern check. */
function passwordClause(password: string): string {
  const verifier = scramVerifier(password);
  if (!isScramVerifier(verifier)) throw new Error("SCRAM verifier has an unexpected shape");
  return `password '${verifier}'`;
}

/** `valid until` from a date we computed (digits, dashes, colons, T, Z only). */
function validUntilClause(expiresAt: string | null): string {
  if (expiresAt === null) return "valid until 'infinity'";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(expiresAt)) throw new Error("Bad expiry date");
  return `valid until '${expiresAt}'`;
}

/**
 * Brings the generated views (reporting.ticket_custom) up to date, so an
 * upgraded install gets its typed custom field columns even when no sweep
 * runs (no CRON_SECRET). Only reads when nothing changed. A failure here
 * mustn't hide the page, so it's logged and reported as "can't rebuild".
 */
async function refreshReportingViews(role: string): Promise<ReportingStatus["views"]> {
  try {
    const result = await ensureReportingViews(getDb(), { role });
    return { ownerOk: result.ownerOk, fixSql: result.fixSql };
  } catch (err) {
    console.error("reporting: couldn't check the generated views", (err as { code?: string })?.code ?? "unknown");
    return { ownerOk: false, fixSql: null };
  }
}

/** Status, connection details and what the app may do. */
export async function getStatus(actor: Actor, options: RoleOptions = {}): Promise<ReportingStatus> {
  assertCan(actor, "settings.manage");
  const db = getDb();
  const role = await resolveRole(db, options);
  const views = await refreshReportingViews(role);
  const [{ reporting: state, org }, roleRow, managerRows, database, piiViews, legacy] = await Promise.all([
    getSettings(["reporting", "org"], db),
    readRole(db, role),
    rows<{ ok: boolean }>(db, sql`select (rolcreaterole or rolsuper) as ok from pg_roles where rolname = current_user`),
    currentDatabase(db),
    rows<{ name: string }>(
      db,
      sql`select table_name as name from information_schema.views where table_schema = ${REPORTING_PII_SCHEMA} order by 1`,
    ),
    readLegacyRole(db, options),
  ]);
  return {
    roleName: role,
    roleExists: roleRow.exists,
    piiShared: roleRow.exists && roleRow.pii,
    createdAt: roleRow.exists ? state.createdAt : null,
    rotatedAt: roleRow.exists ? state.rotatedAt : null,
    expiresAt: toIso(roleRow.validUntil),
    canManageRoles: Boolean(managerRows[0]?.ok),
    legacy,
    views,
    connection: connectionDetails(
      { DATABASE_URL: process.env.DATABASE_URL, DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED },
      database,
      role,
    ),
    piiViews: piiViews.map((v) => v.name),
    timezone: org.timezone,
  };
}

/** Creates the role with a fresh password and the read-only grants. */
export async function create(actor: Actor, options: RoleOptions = {}): Promise<NewCredentials> {
  assertCan(actor, "settings.manage");
  const password = generateReportingPassword();
  const now = new Date().toISOString();
  let role = "";
  try {
    await getDb().transaction(async (tx) => {
      role = await resolveRole(tx, options);
      if ((await readRole(tx, role)).exists) throw new Conflict("The reporting role already exists on this database server.");
      const database = await currentDatabase(tx);
      await runAll(tx, [
        `create role ${quoteIdent(role)} login ${passwordClause(password)}`,
        ...safetyRailsSql(role),
        ...grantBaseSql(database, role),
      ]);
      await setSetting("reporting", { createdAt: now, rotatedAt: now, piiShared: false, expiresAt: null }, tx);
      await writeAdminEvent(tx, actor, {
        type: "reporting_access_created",
        entity: "reporting_access",
        entityId: role,
        newValue: { role, piiShared: false, password: { changed: true } },
      });
    });
  } catch (err) {
    rethrowPrivilegeError(err);
  }
  // The new login should see typed custom field columns straight away.
  await refreshReportingViews(role);
  return { roleName: role, password, expiresAt: null };
}

/** Sets a new password; the old one stops working at once. */
export async function rotate(actor: Actor, input: z.input<typeof RotateInput>, options: RoleOptions = {}): Promise<NewCredentials> {
  assertCan(actor, "settings.manage");
  const { expiresIn90Days } = parseInput(RotateInput, input);
  const password = generateReportingPassword();
  const now = new Date();
  const expiresAt = expiresIn90Days ? new Date(now.getTime() + PASSWORD_LIFETIME_MS).toISOString() : null;
  let role = "";
  try {
    await getDb().transaction(async (tx) => {
      role = await resolveRole(tx, options);
      if (!(await readRole(tx, role)).exists) throw new NotFound("There's no reporting role to rotate. Create access first.");
      await runAll(tx, [`alter role ${quoteIdent(role)} ${passwordClause(password)} ${validUntilClause(expiresAt)}`]);
      const state = await getSetting("reporting", tx);
      await setSetting("reporting", { ...state, rotatedAt: now.toISOString(), expiresAt }, tx);
      await writeAdminEvent(tx, actor, {
        type: "reporting_access_rotated",
        entity: "reporting_access",
        entityId: role,
        newValue: { expiresAt, password: { changed: true } },
      });
    });
  } catch (err) {
    rethrowPrivilegeError(err);
  }
  return { roleName: role, password, expiresAt };
}

/** Shares (or stops sharing) the reporting_pii views with the role. */
export async function setPiiShared(
  actor: Actor,
  input: z.input<typeof SetPiiSharedInput>,
  options: RoleOptions = {},
): Promise<ReportingStatus> {
  assertCan(actor, "settings.manage");
  const { shared } = parseInput(SetPiiSharedInput, input);
  try {
    await getDb().transaction(async (tx) => {
      const role = await resolveRole(tx, options);
      const current = await readRole(tx, role);
      if (!current.exists) throw new NotFound("There's no reporting role yet. Create access first.");
      await runAll(tx, shared ? grantPiiSql(role) : revokePiiSql(role));
      const state = await getSetting("reporting", tx);
      await setSetting("reporting", { ...state, piiShared: shared }, tx);
      await writeAdminEvent(tx, actor, {
        type: shared ? "reporting_pii_shared" : "reporting_pii_unshared",
        entity: "reporting_access",
        entityId: role,
        oldValue: { piiShared: current.pii },
        newValue: { piiShared: shared },
      });
    });
  } catch (err) {
    rethrowPrivilegeError(err);
  }
  return getStatus(actor, options);
}

/** Revokes everything (default privileges and connect included) and drops the role. */
export async function remove(actor: Actor, options: RoleOptions = {}): Promise<void> {
  assertCan(actor, "settings.manage");
  try {
    await getDb().transaction(async (tx) => {
      const role = await resolveRole(tx, options);
      const current = await readRole(tx, role);
      if (!current.exists) throw new NotFound("There's no reporting role to remove.");
      const database = await currentDatabase(tx);
      await runAll(tx, [...revokeAllSql(database, role), `drop role ${quoteIdent(role)}`]);
      await setSetting("reporting", { createdAt: null, rotatedAt: null, piiShared: false, expiresAt: null }, tx);
      await writeAdminEvent(tx, actor, {
        type: "reporting_access_removed",
        entity: "reporting_access",
        entityId: role,
        oldValue: { role, piiShared: current.pii },
      });
    });
  } catch (err) {
    rethrowPrivilegeError(err);
  }
}

/** The SQL to run by hand when the app can't manage roles, names filled in. */
export async function fallbackSql(actor: Actor, options: RoleOptions = {}): Promise<string> {
  assertCan(actor, "settings.manage");
  const db = getDb();
  const [row] = await rows<{ db: string; app: string }>(db, sql`select current_database() as db, current_user as app`);
  return buildFallbackSql(row.db, row.app, await resolveRole(db, options));
}
