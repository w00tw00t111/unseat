// The reporting role name for the database the app is connected to. Split
// from ./role.ts, which stays pure (no database), so its tests need none.

import "server-only";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { reportingRoleName } from "./role";

/** `unseat_reporting_<current database>`, from current_database(). */
export async function currentReportingRoleName(db: Pick<Db, "execute">): Promise<string> {
  const [row] = (await db.execute(sql`select current_database() as name`)) as unknown as { name: string }[];
  return reportingRoleName(row.name);
}
