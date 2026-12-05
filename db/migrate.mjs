// Applies pending SQL migrations from db/migrations, in order.
//
// Plain JavaScript (no TypeScript) so it runs anywhere Node runs: the Vercel
// build, the Docker container at start, or an Azure job.
//
// Safe to run concurrently: a Postgres advisory lock makes a second copy wait
// until the first is done, then it finds nothing left to apply.
//
// Usage: node db/migrate.mjs

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");
// Any fixed number works; it just has to be the same for every copy of this script.
const LOCK_ID = 7_312_026;

function log(message) {
  console.log(`[migrate] ${message}`);
}

// On Vercel, preview deploys share the production database unless Neon
// preview branching is set up, so only production builds migrate.
if (process.env.VERCEL && process.env.VERCEL_ENV !== "production") {
  log(`Skipping: VERCEL_ENV is "${process.env.VERCEL_ENV}", not "production".`);
  process.exit(0);
}

// Neon's pooled URL goes through PgBouncer, which can't hold the session-level
// advisory lock, so Vercel builds use the direct (unpooled) URL. Everywhere
// else DATABASE_URL wins: a local run that points DATABASE_URL at a dev
// database must never be redirected to a cloud database by a leftover
// DATABASE_URL_UNPOOLED from a pulled env file.
const url = process.env.VERCEL
  ? process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
  : process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED;
if (!url) {
  // Rule 11: a missing database must not break the build. The app starts and
  // the status page explains what to connect.
  log("Skipping: DATABASE_URL is not set. Connect a Postgres database, then redeploy.");
  process.exit(0);
}

const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"));
const sql = postgres(url, { max: 1, onnotice: () => {} });

try {
  await sql`select pg_advisory_lock(${LOCK_ID})`;

  await sql`
    create table if not exists _migrations (
      tag text primary key,
      hash text not null,
      applied_at timestamptz not null default now()
    )`;

  const applied = new Map((await sql`select tag, hash from _migrations`).map((row) => [row.tag, row.hash]));
  let count = 0;

  for (const entry of journal.entries) {
    const file = readFileSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), "utf8");
    const hash = createHash("sha256").update(file).digest("hex");

    if (applied.has(entry.tag)) {
      // Editing an applied migration does nothing; write a new one instead.
      if (applied.get(entry.tag) !== hash) log(`Warning: ${entry.tag}.sql changed after it was applied.`);
      continue;
    }

    // drizzle-kit separates statements with this marker.
    const statements = file
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);

    // All or nothing: a failed migration leaves the database unchanged.
    await sql.begin(async (tx) => {
      for (const statement of statements) await tx.unsafe(statement);
      await tx`insert into _migrations (tag, hash) values (${entry.tag}, ${hash})`;
    });
    log(`Applied ${entry.tag}`);
    count++;
  }

  log(count === 0 ? "Database is up to date." : `Done: ${count} migration(s) applied.`);
} catch (err) {
  // Connection errors sometimes have an empty message, so fall back to the code.
  log(`Failed: ${err.message || err.code || String(err)}`);
  process.exitCode = 1;
} finally {
  await sql`select pg_advisory_unlock(${LOCK_ID})`.catch(() => {});
  await sql.end();
}
