// The shared database client.
//
// Import `getDb()` from services only (Rule 14). It connects lazily, so the app
// can start and show /setup with a "connect a database" message instead of
// crashing when DATABASE_URL is missing (Rule 11).

import "server-only";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;

// Reuse one client per server process. In dev, Next.js reloads modules on every
// change, so we park the client on globalThis to avoid leaking connections.
const globalForDb = globalThis as unknown as { unseatDb?: Db; unseatSql?: postgres.Sql };

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

export function getDb(): Db {
  if (globalForDb.unseatDb) return globalForDb.unseatDb;

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set. Connect a Postgres database (Neon on Vercel).");
  }

  // prepare: false keeps us compatible with poolers like PgBouncer (Neon's pooled URL).
  const client = postgres(url, { max: 10, prepare: false });
  globalForDb.unseatSql = client;
  globalForDb.unseatDb = drizzle(client, { schema });
  return globalForDb.unseatDb;
}

/**
 * Close the shared client and forget it. Tests call this in afterAll so the
 * test process can exit and the throwaway database can be dropped.
 */
export async function closeDb(): Promise<void> {
  const sql = globalForDb.unseatSql;
  globalForDb.unseatDb = undefined;
  globalForDb.unseatSql = undefined;
  await sql?.end();
}
