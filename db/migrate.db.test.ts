// Migrations from an empty database, run the way production runs them:
// two copies at once (the advisory lock must serialize them), then again (a no-op).

import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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

  it("creates the reporting views, with personal data only in reporting_pii", async () => {
    const views = await sql`select table_schema || '.' || table_name as name from information_schema.views
      where table_schema in ('reporting', 'reporting_pii')`;
    const names = views.map((v) => v.name);
    for (const view of [
      "reporting.tickets",
      "reporting.ticket_events",
      "reporting.sla_results",
      "reporting.ai_runs",
      "reporting.kb_citations",
      "reporting.install",
      "reporting.dates",
      "reporting.ticket_custom",
      "reporting_pii.tickets",
      "reporting_pii.messages",
      "reporting_pii.ticket_custom",
    ]) {
      expect(names).toContain(view);
    }
    const columns = await sql`select column_name from information_schema.columns where table_schema = 'reporting' and table_name = 'tickets'`;
    const ticketColumns = columns.map((c) => c.column_name);
    for (const gone of ["requester_name", "requester_email", "summary", "custom"]) expect(ticketColumns).not.toContain(gone);
    const [install] = await sql`select install_id from reporting.install`;
    expect(install.install_id).toMatch(/^[0-9a-f-]{36}$/);
    // Every view runs on an empty install.
    for (const view of names) await sql.unsafe(`select * from ${view} limit 1`);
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

// Reporting v2 (0017) on an install that already has data: everything stays,
// personal data leaves the default reporting views, and a reporting role set
// up by hand gets its grants back.
describe("db/migrate.mjs: upgrading a database with data to reporting v2", () => {
  const UPGRADE = "0017_reporting_v2";
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let sql: postgres.Sql;
  // A random role name: roles are cluster-wide and other test files share the server.
  const role = `unseat_reporting_mig_${randomBytes(3).toString("hex")}`;
  const ids: Record<string, string> = {};

  /** Applies migrations up to (not including) `stopAt`, exactly as db/migrate.mjs records them. */
  async function migrateUntil(stopAt: string) {
    await sql`create table if not exists _migrations (tag text primary key, hash text not null, applied_at timestamptz not null default now())`;
    for (const entry of journal.entries as { tag: string }[]) {
      if (entry.tag === stopAt) return;
      const file = readFileSync(`db/migrations/${entry.tag}.sql`, "utf8");
      const hash = createHash("sha256").update(file).digest("hex");
      const statements = file.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
      await sql.begin(async (tx) => {
        for (const statement of statements) await tx.unsafe(statement);
        await tx`insert into _migrations (tag, hash) values (${entry.tag}, ${hash})`;
      });
    }
    throw new Error(`${stopAt} is not in the journal`);
  }

  const count = async (table: string) => Number((await sql.unsafe(`select count(*)::int as n from ${table}`))[0].n);

  beforeAll(async () => {
    temp = await createTempDatabase();
    sql = postgres(temp.url, { max: 1, onnotice: () => {} });
    await migrateUntil(UPGRADE);

    // Data the way a 0.1 install has it. Plain SQL: the Drizzle schema already
    // knows about columns this migration adds.
    const [requester] = await sql`insert into users (name, email, role) values ('Jordan Lee', 'jordan@Northwind-Labs.example', 'requester') returning id`;
    const [agent] = await sql`insert into users (name, email, role) values ('Ava Agent', 'ava@acme-robotics.example', 'agent') returning id`;
    await sql`insert into field_definitions (entity, key, label, type, options) values
      ('ticket', 'steps_tried', 'Steps tried', 'paragraph', '[]'::jsonb),
      ('ticket', 'device_type', 'Device type', 'dropdown', ${sql.json([{ value: "laptop", label: "Laptop" }])})`;
    const [ticket] = await sql`insert into tickets (subject, requester_id, assignee_id, status, resolved_by, resolved_at, first_response_at, summary, custom)
      values ('Laptop will not boot', ${requester.id}, ${agent.id}, 'resolved', 'ai', now() - interval '1 hour', now() - interval '2 hours',
              'Jordan says the laptop shows a black screen', ${sql.json({ steps_tried: "Held the power button for 30 seconds", device_type: "laptop" })})
      returning id, number`;
    const [article] = await sql`insert into kb_articles (title, body_md, published) values ('Laptop shows a black screen', 'Hold the power button.', true) returning id`;
    await sql`insert into ticket_events (ticket_id, type, actor_type, created_at) values
      (${ticket.id}, 'created', 'system', now() - interval '3 hours'),
      (${ticket.id}, 'resolved', 'ai', now() - interval '150 minutes'),
      (${ticket.id}, 'reopened', 'system', now() - interval '140 minutes'),
      (${ticket.id}, 'resolved', 'ai', now() - interval '1 hour')`;
    await sql`insert into messages (ticket_id, channel, direction, visibility, author_type, author_id, body_text) values
      (${ticket.id}, 'email', 'in', 'public', 'requester', ${requester.id}, 'My laptop will not boot'),
      (${ticket.id}, 'email', 'out', 'public', 'ai', null, 'Try holding the power button.')`;
    await sql`insert into ai_runs (ticket_id, step, provider, model, status, output) values
      (${ticket.id}, 'reply', 'openai', 'gpt-test', 'ok', ${sql.json({ decision: "auto_send", confidence: 0.92, cited_article_ids: [article.id] })})`;
    Object.assign(ids, { requester: requester.id, agent: agent.id, ticket: ticket.id, article: article.id });

    // A reporting role set up by hand from the 0.1 docs.
    await sql.unsafe(`create role ${role} nologin`);
    await sql.unsafe(`grant usage on schema reporting to ${role}`);
    await sql.unsafe(`grant select on all tables in schema reporting to ${role}`);
  });

  afterAll(async () => {
    if (sql) {
      // Roles outlive databases: always clean this one up.
      await sql.unsafe(`revoke all on all tables in schema reporting from ${role}`).catch(() => {});
      await sql.unsafe(`revoke all on all tables in schema reporting_pii from ${role}`).catch(() => {});
      await sql.unsafe(`revoke usage on schema reporting from ${role}`).catch(() => {});
      await sql.unsafe(`revoke usage on schema reporting_pii from ${role}`).catch(() => {});
      await sql.unsafe(`drop role if exists ${role}`).catch(() => {});
      await sql.end();
    }
    await temp?.drop();
  });

  it("applies reporting v2 on top of the existing data", async () => {
    const before = { tickets: await count("tickets"), messages: await count("messages"), events: await count("ticket_events"), runs: await count("ai_runs") };
    const { stdout } = await migrate(temp.url);
    expect(stdout).toContain(`Applied ${UPGRADE}`);
    expect(await count("tickets")).toBe(before.tickets);
    expect(await count("messages")).toBe(before.messages);
    expect(await count("ticket_events")).toBe(before.events);
    expect(await count("ai_runs")).toBe(before.runs);
    const [t] = await sql`select summary, custom from tickets where id = ${ids.ticket}`;
    expect(t.summary).toBe("Jordan says the laptop shows a black screen");
    expect(t.custom).toEqual({ steps_tried: "Held the power button for 30 seconds", device_type: "laptop" });
  });

  it("marks existing paragraph fields as personal data, and only those", async () => {
    const rows = await sql`select key, sensitive from field_definitions order by key`;
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { key: "device_type", sensitive: false },
      { key: "steps_tried", sensitive: true },
    ]);
  });

  it("gives the install an id that reporting.install shows", async () => {
    const [setting] = await sql`select value->>'id' as id from settings where key = 'install'`;
    expect(setting.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const [install] = await sql`select install_id::text as install_id, timezone from reporting.install`;
    expect(install).toEqual({ install_id: setting.id, timezone: "UTC" });
  });

  it("returns the existing rows from the reporting views, without personal data", async () => {
    const [t] = await sql`select * from reporting.tickets where id = ${ids.ticket}`;
    expect(t).toMatchObject({
      subject: "Laptop will not boot",
      requester_id: ids.requester,
      requester_domain: "northwind-labs.example",
      assignee_name: "Ava Agent",
      reopen_count: 1,
      agent_public_replies: 0,
      ai_public_replies: 1,
      ai_resolved: true,
      is_merged: false,
    });
    for (const gone of ["requester_name", "requester_email", "summary", "custom"]) expect(t).not.toHaveProperty(gone);

    const [pii] = await sql`select * from reporting_pii.tickets where ticket_id = ${ids.ticket}`;
    expect({ ...pii }).toEqual({
      ticket_id: ids.ticket,
      summary: "Jordan says the laptop shows a black screen",
      requester_name: "Jordan Lee",
      requester_email: "jordan@Northwind-Labs.example",
      subject: "Laptop will not boot",
    });

    const events = await sql`select type from reporting.ticket_events where ticket_id = ${ids.ticket} order by created_at`;
    expect(events.map((e) => e.type)).toEqual(["created", "resolved", "reopened", "resolved"]);
    const citations = await sql`select article_id, decision, confidence::float as confidence from reporting.kb_citations where ticket_id = ${ids.ticket}`;
    expect(citations.map((c) => ({ ...c }))).toEqual([{ article_id: ids.article, decision: "auto_send", confidence: 0.92 }]);
    const sla = await sql`select target, state from reporting.sla_results where ticket_id = ${ids.ticket} order by target`;
    expect(sla.map((r) => ({ ...r }))).toEqual([
      { target: "first_response", state: "no_target" },
      { target: "resolution", state: "no_target" },
    ]);

    // The paragraph field is personal data now: only the PII bridge has it.
    const flat = await sql`select field_key, value_label from reporting.custom_fields_flat where ticket_id = ${ids.ticket}`;
    expect(flat.map((r) => ({ ...r }))).toEqual([{ field_key: "device_type", value_label: "Laptop" }]);
    const flatPii = await sql`select field_key, value_text from reporting_pii.custom_fields_flat where ticket_id = ${ids.ticket}`;
    expect(flatPii.map((r) => ({ ...r }))).toEqual([{ field_key: "steps_tried", value_text: "Held the power button for 30 seconds" }]);
    const [custom] = await sql`select ticket_id, ticket_number from reporting.ticket_custom where ticket_id = ${ids.ticket}`;
    expect(custom.ticket_id).toBe(ids.ticket);
  });

  it("gives a hand-made reporting role its grants back, without personal data", async () => {
    const can = async (object: string) =>
      (await sql`select has_table_privilege(${role}, ${object}, 'select') as ok`)[0].ok as boolean;
    // Recreating reporting.tickets dropped its grant; replaced views kept theirs.
    expect(await can("reporting.tickets")).toBe(false);
    expect(await can("reporting.custom_fields_flat")).toBe(true);

    // The migration re-grants only the fixed role name, which other runs on
    // this shared server may also create. Run the migration's own block
    // against this test's role instead.
    const file = readFileSync(`db/migrations/${UPGRADE}.sql`, "utf8");
    const block = file.slice(file.lastIndexOf("do $$"));
    expect(block).toMatch(/end \$\$;\s*$/);
    await sql.unsafe(block.replaceAll("unseat_reporting", role));

    for (const view of ["reporting.tickets", "reporting.ticket_events", "reporting.kb_citations", "reporting.install", "reporting.ticket_custom", "reporting.dates"]) {
      expect(await can(view), view).toBe(true);
    }
    expect((await sql`select has_schema_privilege(${role}, 'reporting_pii', 'usage') as ok`)[0].ok).toBe(false);
    expect(await can("reporting_pii.tickets")).toBe(false);
  });

  it("skips the re-grant quietly when there's no reporting role", async () => {
    const file = readFileSync(`db/migrations/${UPGRADE}.sql`, "utf8");
    const block = file.slice(file.lastIndexOf("do $$"));
    await expect(sql.unsafe(block.replaceAll("unseat_reporting", `${role}_missing`))).resolves.toBeDefined();
  });

  it("grants nothing to a role that never had access to this database's reporting views", async () => {
    // Roles are server-wide: one set up for another database on the same
    // server must not gain access here just because this database migrated.
    const stranger = `${role}_other`;
    await sql.unsafe(`create role ${stranger} nologin`);
    try {
      const file = readFileSync(`db/migrations/${UPGRADE}.sql`, "utf8");
      const block = file.slice(file.lastIndexOf("do $$"));
      await sql.unsafe(block.replaceAll("unseat_reporting", stranger));
      const [row] = await sql`select has_table_privilege(${stranger}, 'reporting.tickets', 'select') as tickets,
        has_schema_privilege(${stranger}, 'reporting', 'usage') as usage`;
      expect({ ...row }).toEqual({ tickets: false, usage: false });
    } finally {
      await sql.unsafe(`revoke all on all tables in schema reporting from ${stranger}`).catch(() => {});
      await sql.unsafe(`drop role if exists ${stranger}`);
    }
  });
});
