// Small database helpers shared by the reporting access services
// (reporting-access.ts and reporting-access-legacy.ts). Not a service itself:
// nothing here checks permissions, so only those two files import it.

import "server-only";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { Conflict, Forbidden } from "@/lib/errors";
import { REPORTING_PII_SCHEMA, REPORTING_SCHEMA, assertRoleName } from "@/lib/reporting/role";
import { currentReportingRoleName } from "@/lib/reporting/role-db";

export type Tx = Pick<Db, "execute" | "select" | "insert">;

/**
 * Internal only, never part of the public input: lets DB tests use random
 * role names, because roles are shared by every database on a Postgres server.
 */
export type RoleOptions = { roleName?: string; legacyRoleName?: string };

export async function rows<T>(db: Pick<Db, "execute">, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

export async function runAll(db: Pick<Db, "execute">, statements: string[]): Promise<void> {
  for (const statement of statements) await db.execute(sql.raw(statement));
}

export async function currentDatabase(db: Pick<Db, "execute">): Promise<string> {
  const [row] = await rows<{ name: string }>(db, sql`select current_database() as name`);
  return row.name;
}

/** This database's reporting role (`unseat_reporting_<db>`), or the test override. */
export async function resolveRole(db: Pick<Db, "execute">, options: RoleOptions): Promise<string> {
  return assertRoleName(options.roleName ?? (await currentReportingRoleName(db)));
}

export type RoleRow = {
  exists: boolean;
  validUntil: Date | string | null;
  /** May use the `reporting` schema in this database. */
  reporting: boolean;
  /** May use the `reporting_pii` schema in this database (personal data shared). */
  pii: boolean;
};

export async function readRole(db: Pick<Db, "execute">, role: string): Promise<RoleRow> {
  const [row] = await rows<{ valid_until: Date | string | null; reporting: boolean; pii: boolean }>(
    db,
    sql`select rolvaliduntil as valid_until,
               has_schema_privilege(rolname, ${REPORTING_SCHEMA}, 'USAGE') as reporting,
               has_schema_privilege(rolname, ${REPORTING_PII_SCHEMA}, 'USAGE') as pii
        from pg_roles where rolname = ${role}`,
  );
  return row
    ? { exists: true, validUntil: row.valid_until, reporting: row.reporting, pii: row.pii }
    : { exists: false, validUntil: null, reporting: false, pii: false };
}

/** Postgres stores "no expiry" as infinity; we show it as null. */
export function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** The Postgres error code, which Drizzle may wrap in `cause`. */
export function pgCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.cause?.code ?? e?.code;
}

/** Turns Postgres's "not allowed" and friends into typed errors the page can explain. */
export function rethrowPrivilegeError(err: unknown): never {
  const code = pgCode(err);
  if (code === "42501") {
    throw new Forbidden("The app's database user isn't allowed to change this role. Run the SQL below as the database admin instead.");
  }
  if (code === "42710") throw new Conflict("The reporting role already exists on this database server.");
  if (code === "2BP01") {
    // Roles belong to the whole server, so another database on it may still
    // grant this role access.
    throw new Conflict(
      "The reporting role still has access somewhere else on this database server. Remove it there first, or ask the database admin to drop it.",
    );
  }
  throw err;
}
