// The demo history for Reports: idempotent, backdated, fictional, and
// shaped so every report has something to show.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor, userActor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DAY = 86_400_000;

describe("seedDemoHistory", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let demo: typeof import("./reports-demo");
  let reports: typeof import("./reports");

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    demo = await import("./reports-demo");
    reports = await import("./reports");
    db = (await import("@/lib/db/client")).getDb();
    // The sample fields, as setup creates them before any demo tickets.
    await (await import("./fields")).seedDemoFields(systemActor());
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  const count = async (query: ReturnType<typeof sql>) => Number(((await db.execute(query)) as unknown as { n: number }[])[0].n);

  it("creates the history once, and a second run adds nothing", async () => {
    expect(await demo.seedDemoHistory(systemActor())).toEqual({ created: 72 });
    expect(await demo.seedDemoHistory(systemActor())).toEqual({ created: 0 });
    expect(await count(sql`select count(*)::int as n from tickets where 'demo-history' = any(tags)`)).toBe(72);
  });

  it("backdates tickets and their events over five weeks, never in the future", async () => {
    const [span] = (await db.execute(sql`
      select extract(epoch from now() - min(created_at)) / 86400 as oldest_days, max(created_at) <= now() as none_future
      from ticket_events`)) as unknown as { oldest_days: number; none_future: boolean }[];
    expect(Number(span.oldest_days)).toBeGreaterThan(25);
    expect(Number(span.oldest_days)).toBeLessThanOrEqual(36);
    expect(span.none_future).toBe(true);
    // Every ticket's created event matches its created_at.
    expect(
      await count(sql`select count(*)::int as n from tickets t join ticket_events e on e.ticket_id = t.id and e.type = 'created'
        where e.created_at <> t.created_at`),
    ).toBe(0);
    // Resolved tickets have a resolve time after creation and a "resolved" event.
    expect(
      await count(sql`select count(*)::int as n from tickets t where t.status = 'resolved'
        and (t.resolved_at <= t.created_at or not exists (select 1 from ticket_events e where e.ticket_id = t.id and e.type = 'resolved'))`),
    ).toBe(0);
  });

  it("uses fictional .example people only", async () => {
    expect(await count(sql`select count(*)::int as n from users where email not like '%.example'`)).toBe(0);
  });

  it("gives every report something to show", async () => {
    const admin = userActor({ id: "00000000-0000-4000-8000-000000000000", role: "admin" });
    const range = { from: new Date(Date.now() - 36 * DAY).toISOString(), to: new Date(Date.now() + DAY).toISOString() };
    const o = await reports.overview(admin, range);
    expect(o.created).toBe(72);
    expect(o.resolved).toBeGreaterThan(30);
    expect(o.deflection.rate).toBeGreaterThan(0.15);
    expect(o.deflection.rate).toBeLessThan(0.7);
    expect(o.reopen.numerator).toBeGreaterThan(0);
    expect(o.firstResponse.median).toBeGreaterThan(0);
    expect(o.resolution.p90!).toBeGreaterThan(o.resolution.median!);

    const backlog = await reports.backlog(admin, range);
    expect(backlog.reduce((s, b) => s + b.count, 0)).toBeGreaterThan(3);
    expect(backlog.filter((b) => b.count > 0).length).toBeGreaterThanOrEqual(3);

    const cost = await reports.aiCost(admin, range);
    expect(cost.totalUsd).toBeGreaterThan(0);
    expect(cost.unpricedModels).toEqual([]);

    // SLA: due dates from the default policy, some met and some breached.
    expect(o.sla.firstResponse.denominator).toBeGreaterThan(30);
    expect(o.sla.firstResponse.rate).toBeGreaterThan(0.4);
    expect(o.sla.firstResponse.rate).toBeLessThan(1);
    expect(o.sla.resolution.denominator).toBeGreaterThan(20);
    expect(await count(sql`select count(*)::int as n from ticket_events where type = 'sla_breached'`)).toBeGreaterThan(0);

    const device = await reports.breakdown(admin, { filters: range, groupBy: "custom.device_type" });
    expect(device.rows.map((r) => r.label)).toContain("Laptop");
    const workload = await reports.workload(admin, range);
    expect(workload.filter((w) => w.resolved > 0).length).toBeGreaterThanOrEqual(2);
  });
});
