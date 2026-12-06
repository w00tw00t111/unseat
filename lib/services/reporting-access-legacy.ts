// The shared `unseat_reporting` role from before v1.4, set up by hand from
// the old docs. Roles belong to the whole Postgres server, so that one login
// could read every Unseat database on it. Since v1.4 each database has its
// own role (reporting-access.ts); this file finds the old one and retires it
// from this database. It never creates it.

import "server-only";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import { Forbidden, NotFound } from "@/lib/errors";
import { LEGACY_REPORTING_ROLE, assertRoleName, quoteIdent, revokeAllSql } from "@/lib/reporting/role";
import { writeAdminEvent } from "@/lib/settings";
import { currentDatabase, pgCode, readRole, rethrowPrivilegeError, runAll, type RoleOptions } from "./reporting-access-db";

export type LegacyRoleStatus = { roleName: string; piiShared: boolean };

export type LegacyRemoval = {
  /** False when the role still has access to another database on the server, so it was only cut off from this one. */
  dropped: boolean;
};

function legacyRole(options: RoleOptions): string {
  return assertRoleName(options.legacyRoleName ?? LEGACY_REPORTING_ROLE);
}

/** The old role, but only when it can still read this database's reporting views. */
export async function readLegacyRole(db: Pick<Db, "execute">, options: RoleOptions = {}): Promise<LegacyRoleStatus | null> {
  const role = legacyRole(options);
  const row = await readRole(db, role);
  return row.exists && row.reporting ? { roleName: role, piiShared: row.pii } : null;
}

/**
 * Revokes the old role's access to this database, then drops it if nothing
 * else on the server still uses it. Another Unseat database on the same
 * server may still rely on it; that one keeps working until its own admin
 * switches to its per-database login.
 */
export async function removeLegacy(actor: Actor, options: RoleOptions = {}): Promise<LegacyRemoval> {
  assertCan(actor, "settings.manage");
  const role = legacyRole(options);
  let dropped = false;
  try {
    await getDb().transaction(async (tx) => {
      const current = await readRole(tx, role);
      if (!current.exists || !current.reporting) throw new NotFound("The old shared reporting login has no access to this database.");
      const database = await currentDatabase(tx);
      await runAll(tx, revokeAllSql(database, role));
      // A revoke only removes grants this user made. A grant made by someone
      // else (the server admin, following the old docs) survives it.
      if ((await readRole(tx, role)).reporting) {
        throw new Forbidden(
          `Another database user granted ${role} its access, so the app can't take it away. Ask the database admin to run: drop owned by ${quoteIdent(role)}; in this database.`,
        );
      }
      try {
        // A savepoint, so a failed drop keeps the revokes above.
        await tx.transaction((inner) => runAll(inner, [`drop role ${quoteIdent(role)}`]));
        dropped = true;
      } catch (err) {
        // 2BP01: still used by another database. 42501: not ours to drop.
        const code = pgCode(err);
        if (code !== "2BP01" && code !== "42501") throw err;
      }
      await writeAdminEvent(tx, actor, {
        type: "reporting_access_legacy_removed",
        entity: "reporting_access",
        entityId: role,
        oldValue: { role, piiShared: current.pii },
        meta: { dropped },
      });
    });
  } catch (err) {
    rethrowPrivilegeError(err);
  }
  return { dropped };
}
