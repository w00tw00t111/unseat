// How fast are the reports on a bigger helpdesk? Seeds 20,000 tickets spread
// over a year (with their events, messages and AI runs) and times every
// report function. Skipped unless REPORTS_BENCH=1, because it takes a while
// and prints timings rather than checking answers (reports.db.test.ts checks
// the answers).
//
//   REPORTS_BENCH=1 TEST_DATABASE_URL=postgres://... npx vitest run --config vitest.db.config.ts reports-bench

import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, it } from "vitest";
import { systemActor, type Actor } from "@/lib/auth/actor";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const TICKETS = Number(process.env.REPORTS_BENCH_TICKETS ?? 20_000);
const DAY = 86_400_000;

// Vitest may hide console output, so the timings can also go to a file.
function report(line: string) {
  console.log(line);
  if (process.env.REPORTS_BENCH_OUT) appendFileSync(process.env.REPORTS_BENCH_OUT, `${line}
`);
}

describe.skipIf(process.env.REPORTS_BENCH !== "1")("reports benchmark", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let reports: typeof import("./reports");
  const actor: Actor = systemActor();

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    reports = await import("./reports");
    const db = (await import("@/lib/db/client")).getDb();
    const fields = await import("./fields");
    await fields.save(actor, { label: "Device type", type: "dropdown", options: [{ label: "Laptop" }, { label: "Phone" }, { label: "Desktop" }] });
    await fields.save(actor, { label: "Affected apps", type: "multiselect", options: [{ label: "Outlook" }, { label: "Teams" }, { label: "VPN" }] });

    // Everything below is plain SQL with generate_series, so seeding 20k
    // tickets takes seconds rather than minutes.
    await db.execute(sql`
      insert into users (email, name, role)
      select 'agent' || g || '@acme-robotics.example', 'Agent ' || g, 'agent' from generate_series(1, 20) g;
      insert into users (email, name, role) values ('requester@northwind.example', 'Jordan Lee', 'requester');`);
    await db.execute(sql`
      with agents as (select array_agg(id) ids from users where role = 'agent'),
      req as (select id from users where role = 'requester' limit 1),
      base as (
        select g, now() - (random() * 365 * interval '1 day') as created,
          random() as r1, random() as r2, random() as r3
        from generate_series(1, ${TICKETS}) g
      )
      insert into tickets (subject, status, priority, category, tags, requester_id, assignee_id, resolved_by,
        first_response_at, resolved_at, first_response_due_at, resolution_due_at, first_response_breached, custom, created_at, updated_at)
      select 'Ticket ' || g,
        case when created > now() - interval '10 days' and r1 < 0.5 then (array['new','open','pending'])[1 + (g % 3)] else (array['resolved','closed'])[1 + (g % 2)] end,
        (array['low','normal','high','urgent'])[1 + (g % 4)],
        (array['Access','Hardware','Network','Software','Email','Printing','Accounts','Other'])[1 + (g % 8)],
        case when r2 < 0.3 then array['vip'] when r2 < 0.5 then array['vpn','remote'] else '{}' end,
        (select id from req),
        case when r3 < 0.15 then null else (select ids[1 + (g % 20)] from agents) end,
        case when r1 < 0.35 then 'ai' else 'agent' end,
        created + (r2 * 20) * interval '1 hour',
        created + (2 + r3 * 120) * interval '1 hour',
        created + interval '8 hours', created + interval '72 hours',
        r2 * 20 > 8,
        jsonb_build_object('device_type', (array['laptop','phone','desktop'])[1 + (g % 3)],
          'affected_apps', case when r3 < 0.5 then '["outlook"]'::jsonb else '["teams","vpn"]'::jsonb end),
        created, created
      from base`);
    // Open tickets have no resolve time.
    await db.execute(sql`update tickets set resolved_at = null, resolved_by = null where status in ('new','open','pending')`);
    await db.execute(sql`
      insert into ticket_events (ticket_id, type, actor_type, created_at) select id, 'created', 'system', created_at from tickets;
      insert into ticket_events (ticket_id, type, actor_type, created_at) select id, 'resolved', 'user', resolved_at from tickets where resolved_at is not null;
      insert into ticket_events (ticket_id, type, actor_type, created_at) select id, 'sla_breached', 'system', first_response_due_at from tickets where first_response_breached;
      insert into ticket_events (ticket_id, type, actor_type, created_at)
        select id, 'field_changed', 'user', created_at + (n * interval '10 minutes') from tickets, generate_series(1, 5) n;
      insert into messages (ticket_id, direction, author_type, created_at)
        select id, 'in', 'requester', created_at from tickets;
      insert into messages (ticket_id, direction, visibility, author_type, created_at)
        select id, 'out', 'public', case when resolved_by = 'ai' then 'ai' else 'agent' end, first_response_at from tickets;
      insert into ai_runs (ticket_id, step, provider, model, input_tokens, output_tokens, status, created_at)
        select id, 'triage', 'anthropic', 'claude-haiku-5-5', 1000, 200, 'ok', created_at from tickets;
      analyze;`);
    // REPORTS_BENCH_INDEXES=1: try the timestamp indexes proposed for the tickets table.
    if (process.env.REPORTS_BENCH_INDEXES === "1") {
      await db.execute(sql`
        create index on tickets (resolved_at);
        create index on tickets (first_response_at);
        analyze tickets;`);
    }
  }, 600_000);

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  async function time(label: string, fn: () => Promise<unknown>) {
    await fn(); // warm up
    const runs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await fn();
      runs.push(performance.now() - start);
    }
    runs.sort((a, b) => a - b);
    report(`${label.padEnd(36)} median ${runs[2].toFixed(0).padStart(6)} ms   max ${runs[4].toFixed(0).padStart(6)} ms`);
  }

  it("times every report on the last 30 days and the last year", async () => {
    report(`\n${TICKETS} tickets`);
    for (const days of [30, 365]) {
      const f = { from: new Date(Date.now() - days * DAY).toISOString(), to: new Date(Date.now() + DAY).toISOString() };
      report(`-- last ${days} days`);
      await time("overview", () => reports.overview(actor, f));
      await time("volume", () => reports.volume(actor, f));
      await time("backlog", () => reports.backlog(actor, f));
      await time("workload", () => reports.workload(actor, f));
      await time("aiCost", () => reports.aiCost(actor, f));
      await time("breakdown by category", () => reports.breakdown(actor, { filters: f, groupBy: "category" }));
      await time("breakdown by assignee", () => reports.breakdown(actor, { filters: f, groupBy: "assignee" }));
      await time("breakdown by custom multiselect", () => reports.breakdown(actor, { filters: f, groupBy: "custom.affected_apps" }));
      await time("overview, filtered by custom field", () => reports.overview(actor, { ...f, custom: { device_type: "laptop" } }));
    }
  }, 600_000);

  // What a BI tool runs: a full load and a "last 30 days" load of the two
  // fact views. Prints each plan's time and any sequential scan on messages
  // or ticket_events, which would mean a full table read per ticket.
  it("explains the reporting views", async () => {
    const db = (await import("@/lib/db/client")).getDb();
    const queries = {
      "reporting.tickets, all": sql`select * from reporting.tickets`,
      "reporting.tickets, last 30 days": sql`select * from reporting.tickets where created_at >= now() - interval '30 days'`,
      "reporting.ticket_events, all": sql`select * from reporting.ticket_events`,
      "reporting.ticket_events, last 30 days": sql`select * from reporting.ticket_events where created_at >= now() - interval '30 days'`,
    };
    for (const [label, query] of Object.entries(queries)) {
      await db.execute(query); // warm up
      const rows = (await db.execute(sql`explain (analyze, buffers, format text) ${query}`)) as unknown as Record<string, string>[];
      const plan = rows.map((r) => r["QUERY PLAN"]);
      const scans = plan.filter((line) => /Seq Scan on (messages|ticket_events)/.test(line)).map((line) => line.trim());
      const start = performance.now();
      const result = (await db.execute(query)) as unknown as unknown[];
      report(`${label.padEnd(40)} ${plan.at(-1)?.trim()}   fetched ${result.length} rows in ${(performance.now() - start).toFixed(0)} ms`);
      for (const line of scans) report(`   ${line}`);
      if (process.env.REPORTS_BENCH_PLANS === "1") for (const line of plan) report(`   | ${line}`);
    }
  }, 600_000);
});
