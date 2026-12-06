// The read-only Postgres role that Power BI (or any BI tool) logs in as, and
// the exact SQL that grants and revokes its access (docs/reporting-views.md).
//
// Role statements (create role, grant, alter default privileges) can't take
// bind parameters, so every builder here only accepts names that passed a
// strict check, and quotes them as identifiers. Pure functions: no database.

import { createHash } from "node:crypto";

/**
 * The single shared role name used before v1.4 (set up by hand from the old
 * docs). Roles belong to the whole Postgres server, so one shared name let a
 * login reach every Unseat database on that server. Kept only to find and
 * retire such a role.
 */
export const LEGACY_REPORTING_ROLE = "unseat_reporting";

const ROLE_PREFIX = "unseat_reporting_";
const MAX_IDENTIFIER = 63; // Postgres truncates longer names (NAMEDATALEN - 1).

/** Schemas the role may read. `reporting_pii` only when personal data is shared. */
export const REPORTING_SCHEMA = "reporting";
export const REPORTING_PII_SCHEMA = "reporting_pii";

/** Safety rails from the spec: limits that keep a BI tool from hurting the app. */
export const REPORTING_STATEMENT_TIMEOUT = "120s";
export const REPORTING_CONNECTION_LIMIT = 10;

// Plain lowercase names only. Tests use random names with the same prefix.
const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * The reporting role for one database: `unseat_reporting_<database>`. One
 * login per database means a server hosting several clients' Unseat
 * databases (an MSP) can never have one login read more than one client.
 *
 * The database name is lowercased and anything outside [a-z0-9_] becomes
 * `_`. When that changes the name, or it has to be shortened to fit 63
 * characters, a short hash of the real name is added, so "Acme-IT" and
 * "acme_it" (two different databases) never share a role.
 */
export function reportingRoleName(database: string): string {
  if (!database) throw new Error("Database name is required");
  const clean = database.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  const plain = ROLE_PREFIX + clean;
  if (clean === database && plain.length <= MAX_IDENTIFIER) return plain;
  const hash = createHash("sha256").update(database).digest("hex").slice(0, 8);
  const room = MAX_IDENTIFIER - ROLE_PREFIX.length - hash.length - 1;
  return `${ROLE_PREFIX}${clean.slice(0, room)}_${hash}`;
}

/** Throws unless `name` is a plain lowercase Postgres role name. */
export function assertRoleName(name: string): string {
  if (!ROLE_NAME.test(name)) throw new Error(`Not a valid role name: ${JSON.stringify(name)}`);
  return name;
}

/**
 * Quotes any identifier (e.g. a database name like `my-db`) for SQL. Doubling
 * embedded quotes is Postgres's own rule; a NUL byte can't appear in a name.
 */
export function quoteIdent(name: string): string {
  if (!name || name.includes("\0")) throw new Error("Not a valid identifier");
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * `alter default privileges` only covers objects created by the role that
 * runs it. The app runs it as itself, which is right. Someone running the SQL
 * by hand as a server admin must name the app's role with `for role`.
 */
function defaultsFor(forRole?: string): string {
  return forRole ? ` for role ${quoteIdent(forRole)}` : "";
}

/**
 * The read access every reporting role gets: connect, and the `reporting`
 * views. `forRole`: the app's database role, when someone else runs this.
 */
export function grantBaseSql(database: string, role: string, forRole?: string): string[] {
  const r = quoteIdent(assertRoleName(role));
  return [
    `grant connect on database ${quoteIdent(database)} to ${r}`,
    `grant usage on schema ${REPORTING_SCHEMA} to ${r}`,
    `grant select on all tables in schema ${REPORTING_SCHEMA} to ${r}`,
    // Views the app adds later (e.g. a rebuilt ticket_custom) stay readable.
    `alter default privileges${defaultsFor(forRole)} in schema ${REPORTING_SCHEMA} grant select on tables to ${r}`,
  ];
}

/** The settings that make the role safe to hand to a BI tool. */
export function safetyRailsSql(role: string): string[] {
  const r = quoteIdent(assertRoleName(role));
  return [
    // Belt and braces: the role owns nothing and has no write grants anyway.
    `alter role ${r} set default_transaction_read_only = on`,
    `alter role ${r} set statement_timeout = '${REPORTING_STATEMENT_TIMEOUT}'`,
    // JIT compiling adds seconds to a full-table BI load and gains nothing there.
    `alter role ${r} set jit = off`,
    `alter role ${r} connection limit ${REPORTING_CONNECTION_LIMIT}`,
  ];
}

/** Shares personal data: the `reporting_pii` views become readable. */
export function grantPiiSql(role: string, forRole?: string): string[] {
  const r = quoteIdent(assertRoleName(role));
  return [
    `grant usage on schema ${REPORTING_PII_SCHEMA} to ${r}`,
    `grant select on all tables in schema ${REPORTING_PII_SCHEMA} to ${r}`,
    `alter default privileges${defaultsFor(forRole)} in schema ${REPORTING_PII_SCHEMA} grant select on tables to ${r}`,
  ];
}

/** Stops sharing personal data, including views created later. */
export function revokePiiSql(role: string): string[] {
  const r = quoteIdent(assertRoleName(role));
  return [
    `alter default privileges in schema ${REPORTING_PII_SCHEMA} revoke select on tables from ${r}`,
    `revoke select on all tables in schema ${REPORTING_PII_SCHEMA} from ${r}`,
    `revoke usage on schema ${REPORTING_PII_SCHEMA} from ${r}`,
  ];
}

/**
 * Everything `drop role` needs gone first. Postgres refuses to drop a role
 * that still holds privileges or default privileges in any schema.
 */
export function revokeAllSql(database: string, role: string): string[] {
  const r = quoteIdent(assertRoleName(role));
  return [
    ...revokePiiSql(role),
    `alter default privileges in schema ${REPORTING_SCHEMA} revoke select on tables from ${r}`,
    `revoke select on all tables in schema ${REPORTING_SCHEMA} from ${r}`,
    `revoke usage on schema ${REPORTING_SCHEMA} from ${r}`,
    `revoke connect on database ${quoteIdent(database)} from ${r}`,
  ];
}

/** Stands in for a real password in the hand-run SQL; the admin replaces it. */
export const PLACEHOLDER_PASSWORD = "replace-with-a-long-random-password";

/**
 * The SQL an admin runs by hand when the app's database user can't create
 * roles. Same grants the app would apply, with the database name filled in.
 * `appRole` is the app's own database role, the one that creates the views.
 */
export function fallbackSql(database: string, appRole: string, role: string = reportingRoleName(database)): string {
  const r = quoteIdent(assertRoleName(role));
  return [
    "-- Read-only reporting role for Power BI. Run as the database server's admin.",
    `create role ${r} login password '${PLACEHOLDER_PASSWORD}';`,
    ...safetyRailsSql(role).map((s) => `${s};`),
    ...grantBaseSql(database, role, appRole).map((s) => `${s};`),
    "",
    "-- Optional: share personal data (requester names and emails, message text).",
    ...grantPiiSql(role, appRole).map((s) => `-- ${s};`),
  ].join("\n");
}
