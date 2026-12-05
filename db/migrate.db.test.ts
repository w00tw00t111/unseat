// Migrations from an empty database, run the way production runs them:
// two copies at once (the advisory lock must serialize them), then again (a no-op).

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const journal = JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"));

function migrate(url: string) {
  // Strip VERCEL so the "preview deploy" skip never triggers in tests.
  const env = { ...process.env, DATABASE_URL: url, DATABASE_URL_UNPOOLED: "", VERCEL: "" };
  return run("node", ["db/migrate.mjs"], { env });
}

describe("db/migrate.mjs", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let sql: postgres.Sql;

  beforeAll(async () => {
    temp = await createTempDatabase();
    sql = postgres(temp.url, { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    await sql?.end();
    await temp?.drop();
  });

  it("applies every migration once, even when two copies run at the same time", async () => {
    await Promise.all([migrate(temp.url), migrate(temp.url)]);
    const rows = await sql`select tag from _migrations order by tag`;
    expect(rows.map((r) => r.tag)).toEqual(journal.entries.map((e: { tag: string }) => e.tag));
  });

  it("is a no-op the second time", async () => {
    const { stdout } = await migrate(temp.url);
    expect(stdout).toContain("Database is up to date.");
  });

  it("creates every table in the data model", async () => {
    const rows = await sql`select table_name from information_schema.tables where table_schema = 'public'`;
    const tables = rows.map((r) => r.table_name);
    for (const table of [
      "settings",
      "users",
      "sessions",
      "accounts",
      "verifications",
      "auth_rate_limits",
      "tickets",
      "messages",
      "attachments",
      "ticket_events",
      "admin_events",
      "field_definitions",
      "kb_articles",
      "ai_runs",
      "workflows",
      "workflow_runs",
      "actions",
      "api_keys",
      "jobs",
      "sla_policies",
      "business_calendars",
      "mailboxes",
      "notifications",
      "rate_limits",
    ]) {
      expect(tables).toContain(table);
    }
  });

  it("keeps the knowledge base search vector up to date", async () => {
    await sql`insert into kb_articles (title, body_md, published) values ('Reset your VPN password', 'Open the portal and click reset.', true)`;
    const rows = await sql`select title from kb_articles where search @@ plainto_tsquery('english', 'vpn passwords')`;
    expect(rows).toHaveLength(1);
  });

  it("gives new tickets a #number and rejects unknown statuses", async () => {
    const [user] = await sql`insert into users (name, email) values ('Sam Rivera', 'sam@acme-robotics.example') returning id`;
    const [ticket] = await sql`insert into tickets (subject, requester_id) values ('Laptop will not boot', ${user.id}) returning number, status`;
    expect(ticket.number).toBeGreaterThan(0);
    expect(ticket.status).toBe("new");
    await expect(
      sql`insert into tickets (subject, requester_id, status) values ('x', ${user.id}, 'banana')`,
    ).rejects.toThrow(/tickets_status_check/);
  });
});
