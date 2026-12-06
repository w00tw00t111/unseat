// The starter Power BI model's measures, written as SQL on the reporting
// views, must give the Reports page's numbers (lib/services/reports.ts).
//
// Power BI can't run in a test, so each query below follows its DAX measure
// in integrations/powerbi/build-starter.mjs step for step: the same views,
// the same *_date_local columns for the range, the same merged and runbook
// task filters. If a measure changes, change its twin here. This catches a
// measure built on the wrong column or filter; the DAX syntax itself is
// checked by opening the project in Power BI Desktop.
//
// Runs on the five weeks of demo history, in a non-UTC time zone so the
// local dates matter.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor, userActor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import type { Overview } from "@/lib/services/reports";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const TIME_ZONE = "America/New_York";

describe("starter Power BI measures match the Reports page", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let overview: Overview;
  let aiCostUsd: number;
  // The last 30 days, as local dates (Power BI's date slicer) and as UTC instants (the Reports page).
  let range: { fromDate: string; toDate: string; from: string; to: string };

  const one = async <T>(query: ReturnType<typeof sql>) => ((await db.execute(query)) as unknown as T[])[0];

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    db = (await import("@/lib/db/client")).getDb();
    await db.execute(sql`insert into settings (key, value) values ('org', ${JSON.stringify({ name: "Acme Robotics", timezone: TIME_ZONE })}::jsonb)
      on conflict (key) do update set value = settings.value || excluded.value`);
    await (await import("@/lib/services/fields")).seedDemoFields(systemActor());
    await (await import("@/lib/services/reports-demo")).seedDemoHistory(systemActor());
    await (await import("@/lib/services/ai-prices")).syncModelPrices(db);

    range = await one(sql`
      select ((now() at time zone ${TIME_ZONE})::date - 29)::text as "fromDate",
             ((now() at time zone ${TIME_ZONE})::date)::text as "toDate",
             (((now() at time zone ${TIME_ZONE})::date - 29)::timestamp at time zone ${TIME_ZONE})::text as "from",
             (((now() at time zone ${TIME_ZONE})::date + 1)::timestamp at time zone ${TIME_ZONE})::text as "to"`);
    const reports = await import("@/lib/services/reports");
    const admin = userActor({ id: "00000000-0000-4000-8000-000000000000", role: "admin" });
    const window = { from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() };
    overview = await reports.overview(admin, window);
    aiCostUsd = (await reports.aiCost(admin, window)).totalUsd;
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  // The Reports page's "counted" tickets: not merged into another, not a runbook task.
  const counted = sql`not t.is_merged and not t.is_runbook_task`;
  const between = (column: ReturnType<typeof sql>) => sql`${column} between ${range.fromDate}::date and ${range.toDate}::date`;

  it("has data to compare", () => {
    expect(overview.created).toBeGreaterThan(10);
    expect(overview.resolved).toBeGreaterThan(5);
  });

  it("Tickets created", async () => {
    const r = await one<{ n: number }>(sql`
      select count(distinct e.ticket_id)::int as n from reporting.ticket_events e join reporting.tickets t on t.id = e.ticket_id
      where e.type = 'created' and ${between(sql`e.created_date_local`)} and ${counted}`);
    expect(r.n).toBe(overview.created);
  });

  it("Tickets resolved, Resolved by AI and Resolved by AI %", async () => {
    const r = await one<{ resolved: number; ai: number }>(sql`
      select count(*)::int as resolved, count(*) filter (where t.ai_resolved)::int as ai
      from reporting.tickets t
      where t.status in ('resolved', 'closed') and ${between(sql`t.resolved_date_local`)} and ${counted}`);
    expect(r.resolved).toBe(overview.resolved);
    expect(r.ai).toBe(overview.deflection.numerator);
    expect(r.ai / r.resolved).toBeCloseTo(overview.deflection.rate!, 10);
  });

  it("Median and P90 first response hours", async () => {
    const r = await one<{ median: number; p90: number }>(sql`
      select percentile_cont(0.5) within group (order by t.first_response_seconds) as median,
             percentile_cont(0.9) within group (order by t.first_response_seconds) as p90
      from reporting.tickets t where ${between(sql`t.first_response_date_local`)} and ${counted}`);
    // first_response_seconds is rounded to whole seconds; the Reports page isn't.
    expect(Math.abs(Number(r.median) - overview.firstResponse.median!)).toBeLessThanOrEqual(1);
    expect(Math.abs(Number(r.p90) - overview.firstResponse.p90!)).toBeLessThanOrEqual(1);
  });

  it("Median and P90 resolution hours", async () => {
    const r = await one<{ median: number; p90: number }>(sql`
      select percentile_cont(0.5) within group (order by t.resolution_seconds) as median,
             percentile_cont(0.9) within group (order by t.resolution_seconds) as p90
      from reporting.tickets t
      where t.status in ('resolved', 'closed') and ${between(sql`t.resolved_date_local`)} and ${counted}`);
    expect(Math.abs(Number(r.median) - overview.resolution.median!)).toBeLessThanOrEqual(1);
    expect(Math.abs(Number(r.p90) - overview.resolution.p90!)).toBeLessThanOrEqual(1);
  });

  it("Reopen rate", async () => {
    const r = await one<{ eligible: number; reopened: number }>(sql`
      with first_resolved as (
        select e.ticket_id, min(e.created_at) as at
        from reporting.ticket_events e join reporting.tickets t on t.id = e.ticket_id
        where e.type = 'resolved' and ${between(sql`e.created_date_local`)} and ${counted}
        group by e.ticket_id
      )
      select count(*)::int as eligible,
             count(*) filter (where exists (select 1 from reporting.ticket_events o
               where o.ticket_id = f.ticket_id and o.type = 'reopened' and o.created_at > f.at))::int as reopened
      from first_resolved f`);
    expect(r.eligible).toBe(overview.reopen.denominator);
    expect(r.reopened).toBe(overview.reopen.numerator);
  });

  it("SLA breaches", async () => {
    const r = await one<{ n: number }>(sql`
      select count(*)::int as n from reporting.ticket_events e join reporting.tickets t on t.id = e.ticket_id
      where e.type = 'sla_breached' and ${between(sql`e.created_date_local`)} and not t.is_runbook_task`);
    expect(r.n).toBe(overview.slaBreaches);
  });

  it("First response SLA %", async () => {
    const r = await one<{ eligible: number; met: number }>(sql`
      with s as (
        select s.*, case when s.achieved_at is null then t.first_response_due_date_local
                         else least(t.first_response_date_local, t.first_response_due_date_local) end as range_date
        from reporting.sla_results s join reporting.tickets t on t.id = s.ticket_id
        where s.target = 'first_response' and ${counted}
      )
      select count(*)::int as eligible,
             count(*) filter (where achieved_at is not null and achieved_at <= due_at)::int as met
      from s
      where due_at is not null and (achieved_at is not null or seconds_to_spare <= 0) and ${between(sql`range_date`)}`);
    expect(r.eligible).toBe(overview.sla.firstResponse.denominator);
    expect(r.met).toBe(overview.sla.firstResponse.numerator);
  });

  it("Resolution SLA %", async () => {
    const r = await one<{ eligible: number; met: number }>(sql`
      with s as (
        select s.*, (t.status in ('resolved', 'closed') and s.achieved_at is not null) as done,
               case when t.status in ('resolved', 'closed') and s.achieved_at is not null
                    then least(t.resolved_date_local, t.resolution_due_date_local)
                    else t.resolution_due_date_local end as range_date
        from reporting.sla_results s join reporting.tickets t on t.id = s.ticket_id
        where s.target = 'resolution' and ${counted}
      )
      select count(*)::int as eligible, count(*) filter (where done and achieved_at <= due_at)::int as met
      from s
      where due_at is not null and (done or (achieved_at is null and seconds_to_spare <= 0)) and ${between(sql`range_date`)}`);
    expect(r.eligible).toBe(overview.sla.resolution.denominator);
    expect(r.met).toBe(overview.sla.resolution.numerator);
  });

  it("AI cost", async () => {
    const r = await one<{ usd: string | null }>(sql`
      select sum(a.cost_usd) as usd from reporting.ai_runs a join reporting.tickets t on t.id = a.ticket_id
      where ${between(sql`a.created_date_local`)} and not t.is_runbook_task`);
    // cost_usd is rounded to six decimals per AI step.
    expect(Math.abs(Number(r.usd ?? 0) - aiCostUsd)).toBeLessThan(0.001);
  });
});
