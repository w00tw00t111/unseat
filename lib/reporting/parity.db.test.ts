// The reporting views give the same numbers as the Reports page
// (docs/reporting-views.md, "The full definitions").
//
// Seeds the sample history (five weeks of tickets, some answered by the AI,
// some reopened, with SLA targets), merges two tickets so the "leave merged
// tickets out" rule is exercised, then computes each number twice: once with
// lib/services/reports.ts and once with plain SQL over the reporting views,
// the way a Power BI or Metabase user would. They must match exactly.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor, userActor } from "@/lib/auth/actor";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DAY = 86_400_000;

describe("reporting views match the Reports page", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let sql: postgres.Sql;
  let reports: typeof import("@/lib/services/reports");
  const admin = userActor({ id: "00000000-0000-4000-8000-000000000000", role: "admin" });
  const now = Date.now();
  // All of the sample history, and a 30-day window that cuts through it.
  const ranges = {
    all: { from: new Date(now - 40 * DAY).toISOString(), to: new Date(now + DAY).toISOString() },
    last30: { from: new Date(now - 30 * DAY).toISOString(), to: new Date(now).toISOString() },
  };

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    sql = postgres(temp.url, { max: 1, onnotice: () => {} });
    reports = await import("@/lib/services/reports");
    await (await import("@/lib/services/fields")).seedDemoFields(systemActor());
    expect(await (await import("@/lib/services/reports-demo")).seedDemoHistory(systemActor())).toEqual({ created: 72 });

    // Merge an AI-resolved ticket and a ticket with a first response target
    // into an open one. The Reports page leaves both out of its ticket numbers.
    const [aiResolved] = await sql`select t.id from tickets t where t.resolved_by = 'ai' and t.status = 'resolved'
      and not exists (select 1 from messages m where m.ticket_id = t.id and m.direction = 'out' and m.visibility = 'public' and m.author_type = 'agent')
      order by t.number limit 1`;
    const [withSla] = await sql`select id from tickets where first_response_due_at is not null and first_response_at is not null
      and id <> ${aiResolved.id} order by number limit 1`;
    const [primary] = await sql`select id from tickets where status = 'open' and id not in (${aiResolved.id}, ${withSla.id}) order by number limit 1`;
    expect(aiResolved && withSla && primary).toBeTruthy();
    await sql`update tickets set merged_into_id = ${primary.id}, merged_at = now() where id in (${aiResolved.id}, ${withSla.id})`;
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await sql?.end();
    await temp?.drop();
  });

  const counted = `not t.is_merged and not t.is_runbook_task`;
  const one = async (query: string, r: { from: string; to: string }) =>
    (await sql.unsafe(query, [r.from, r.to]))[0] as Record<string, number>;

  it("has merged tickets and every kind of number to compare", async () => {
    const [row] = await sql`select count(*) filter (where is_merged)::int as merged, count(*) filter (where ai_resolved)::int as ai,
      sum(reopen_count)::int as reopens from reporting.tickets`;
    expect(row.merged).toBe(2);
    expect(row.ai).toBeGreaterThan(5);
    expect(row.reopens).toBeGreaterThan(0);
  });

  for (const [name, r] of Object.entries(ranges)) {
    it(`Resolved by AI matches (${name})`, async () => {
      const o = await reports.overview(admin, r);
      const view = await one(
        `select count(*) filter (where t.ai_resolved)::int as ai_resolved, count(*)::int as resolved
         from reporting.tickets t
         where t.status in ('resolved', 'closed') and t.resolved_at >= $1::timestamptz and t.resolved_at < $2::timestamptz and ${counted}`,
        r,
      );
      expect(o.deflection.numerator).toBeGreaterThan(0);
      expect({ ai_resolved: view.ai_resolved, resolved: view.resolved }).toEqual({ ai_resolved: o.deflection.numerator, resolved: o.deflection.denominator });
    });

    it(`Resolved by AI matches per category (${name})`, async () => {
      const b = await reports.breakdown(admin, { filters: r, groupBy: "category" });
      const rows = await sql.unsafe(
        `select t.category, count(*) filter (where t.ai_resolved)::int as ai_resolved
         from reporting.tickets t
         where t.status in ('resolved', 'closed') and t.resolved_at >= $1::timestamptz and t.resolved_at < $2::timestamptz and ${counted}
         group by 1`,
        [r.from, r.to],
      );
      const fromView = Object.fromEntries(rows.filter((x) => x.ai_resolved > 0).map((x) => [x.category ?? null, x.ai_resolved]));
      const fromReports = Object.fromEntries(b.rows.filter((x) => x.aiResolved > 0).map((x) => [x.group, x.aiResolved]));
      expect(fromView).toEqual(fromReports);
    });

    it(`SLA compliance from reporting.sla_results matches (${name})`, async () => {
      const o = await reports.overview(admin, r);
      for (const [target, ratio] of [
        ["first_response", o.sla.firstResponse],
        ["resolution", o.sla.resolution],
      ] as const) {
        // Eligible: answered (or resolved), or past due. The range applies to
        // whichever came first. A resolved_at only counts while the ticket is resolved or closed.
        const view = await one(
          `select count(*) filter (where s.state = 'met')::int as met, count(*)::int as eligible
           from reporting.sla_results s join reporting.tickets t on t.id = s.ticket_id
           cross join lateral (select case when s.target = 'resolution' and t.status not in ('resolved', 'closed') then null else s.achieved_at end as achieved_at) a
           where s.target = '${target}' and s.due_at is not null and ${counted}
             and (a.achieved_at is not null or s.due_at <= now())
             and least(coalesce(a.achieved_at, s.due_at), s.due_at) >= $1::timestamptz
             and least(coalesce(a.achieved_at, s.due_at), s.due_at) < $2::timestamptz`,
          r,
        );
        expect(ratio.denominator, target).toBeGreaterThan(0);
        expect({ target, met: view.met, eligible: view.eligible }).toEqual({ target, met: ratio.numerator, eligible: ratio.denominator });
      }
    });
  }

  it("the reopen count matches the reopen rate over the whole history", async () => {
    const o = await reports.overview(admin, ranges.all);
    const r = ranges.all;
    const view = await one(
      `select count(*) filter (where t.reopen_count > 0)::int as reopened, count(*)::int as eligible
       from reporting.tickets t
       where ${counted} and exists (select 1 from reporting.ticket_events e
         where e.ticket_id = t.id and e.type = 'resolved' and e.created_at >= $1::timestamptz and e.created_at < $2::timestamptz)`,
      r,
    );
    expect(o.reopen.numerator).toBeGreaterThan(0);
    expect({ reopened: view.reopened, eligible: view.eligible }).toEqual({ reopened: o.reopen.numerator, eligible: o.reopen.denominator });
    // And reopen_count is the number of reopened events.
    const [events] = await sql`select (select count(*)::int from reporting.ticket_events where type = 'reopened') as events,
      (select sum(reopen_count)::int from reporting.tickets) as total`;
    expect(events.total).toBe(events.events);
  });
});
