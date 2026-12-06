// Reports against a real Postgres, with a small hand-built history whose
// right answers are worked out below, so every metric is checked against an
// exact number (medians and p90s included). Also checks the reporting views
// and the read-only role from docs/reporting-views.md.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor, userActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { aiRuns, messages, ticketEvents, tickets, users } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("reports", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let reports: typeof import("./reports");
  let admin: Actor;
  let agentA: { id: string };
  let agentB: { id: string };
  let requesterId: string;
  const now = Date.now();
  // The last 30 days (plus an hour, so "now" is inside the range).
  const range = { from: new Date(now - 30 * DAY).toISOString(), to: new Date(now + HOUR).toISOString() };
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    reports = await import("./reports");
    db = (await import("@/lib/db/client")).getDb();
    const fields = await import("./fields");

    const [a, b, adminRow, requester] = await db
      .insert(users)
      .values([
        { email: "ava@acme-robotics.example", name: "Ava Agent", role: "agent" },
        { email: "ben@acme-robotics.example", name: "Ben Agent", role: "agent" },
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "jordan@northwind.example", name: "Jordan Lee", role: "requester" },
      ])
      .returning({ id: users.id });
    agentA = a;
    agentB = b;
    admin = userActor({ id: adminRow.id, role: "admin" });
    requesterId = requester.id;

    await fields.save(systemActor(), {
      label: "Device type",
      type: "dropdown",
      options: [{ label: "Laptop" }, { label: "Phone" }],
    });
    await fields.save(systemActor(), {
      label: "Affected apps",
      type: "multiselect",
      options: [{ label: "Outlook" }, { label: "Teams" }],
    });

    // The history. Times are hours after the ticket was created.
    await seed("T1", { ageDays: 10, status: "resolved", category: "Access", custom: { device_type: "laptop", affected_apps: ["outlook", "teams"] },
      firstResponseH: 1, resolves: [2], resolvedBy: "ai", frDueH: 2, resDueH: 8 });
    await seed("T2", { ageDays: 9, status: "resolved", category: "Access", firstResponseH: 0.5, resolves: [4], resolvedBy: "ai", agentReply: true });
    await seed("T3", { ageDays: 8, status: "resolved", category: "Hardware", assignee: agentA.id, custom: { device_type: "phone", affected_apps: ["teams"] },
      firstResponseH: 2, resolves: [5, 10], reopenH: 6, resolvedBy: "agent", frDueH: 1, resDueH: 8, breachH: 1 });
    await seed("T4", { ageDays: 2 / 24, status: "open", category: "Hardware", assignee: agentA.id, custom: { device_type: "laptop" } });
    await seed("T5", { ageDays: 2, status: "pending", category: "Network", frDueH: 1, breachH: 1 });
    await seed("T6", { ageDays: 5, status: "open", assignee: agentB.id, firstResponseH: 3, frDueH: 4 });
    await seed("T7", { ageDays: 40, status: "open" });

    // More field types for grouping (Rule 7). T1 is left alone: the reporting-view test reads it.
    await fields.save(systemActor(), { label: "Renewal date", type: "date" });
    await fields.save(systemActor(), { label: "Seats", type: "number" });
    await fields.save(systemActor(), { label: "Approver", type: "agent" });
    await fields.save(systemActor(), { label: "VIP", type: "checkbox" });
    const { sql: q } = await import("drizzle-orm");
    await db.execute(q`update tickets set custom = custom || ${JSON.stringify({ renewal_date: "2026-11-03", seats: 5, approver: agentA.id, vip: true })}::jsonb where id = ${ids.T2}`);
    await db.execute(q`update tickets set custom = custom || ${JSON.stringify({ renewal_date: "2026-11-20", seats: 5, vip: false })}::jsonb where id = ${ids.T3}`);
    await db.execute(q`update tickets set custom = custom || ${JSON.stringify({ renewal_date: "2027-01-15", seats: 12, approver: agentB.id })}::jsonb where id = ${ids.T6}`);

    // AI runs on T1 (in range) and T7 (40 days ago, out of range).
    await db.insert(aiRuns).values([
      { ticketId: ids.T1, step: "triage", provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 1000, outputTokens: 200, status: "ok", createdAt: at(ids.T1, 10, 0) },
      { ticketId: ids.T1, step: "summary", provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 1000, outputTokens: 200, status: "ok", createdAt: at(ids.T1, 10, 0) },
      { ticketId: ids.T1, step: "answer", provider: "anthropic", model: "claude-sonnet-5-5", inputTokens: 500, outputTokens: 100, status: "ok", createdAt: at(ids.T1, 10, 0) },
      { ticketId: ids.T1, step: "draft", provider: "mock", model: "mock-model", inputTokens: 50, outputTokens: 10, status: "ok", createdAt: at(ids.T1, 10, 0) },
      { ticketId: ids.T1, step: "kb_search", provider: "postgres", model: "full-text search", inputTokens: 0, outputTokens: 0, status: "ok", createdAt: at(ids.T1, 10, 0) },
      { ticketId: ids.T7, step: "triage", provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 9999, outputTokens: 9999, status: "ok", createdAt: new Date(now - 40 * DAY) },
    ]);
  });

  // Like a real install: every ticket sits in the default department and every
  // agent belongs to it, so agents see these tickets (reports are scoped by department).
  beforeAll(async () => {
    await db.execute(sql`update tickets set team_id = '00000000-0000-4000-8000-00000000c001' where team_id is null`);
    await db.execute(sql`insert into team_members (team_id, user_id)
      select '00000000-0000-4000-8000-00000000c001', id from users where role in ('agent', 'admin') on conflict do nothing`);
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  // ---------------------------------------------------------------------------

  const created: Record<string, number> = {};
  function at(_id: string, ageDays: number, afterH: number) {
    return new Date(now - ageDays * DAY + afterH * HOUR);
  }

  async function seed(
    name: string,
    t: {
      ageDays: number;
      status: "new" | "open" | "pending" | "resolved";
      category?: string;
      assignee?: string;
      custom?: Record<string, unknown>;
      firstResponseH?: number;
      resolves?: number[];
      reopenH?: number;
      resolvedBy?: "ai" | "agent";
      agentReply?: boolean;
      frDueH?: number;
      resDueH?: number;
      breachH?: number;
    },
  ) {
    const start = now - t.ageDays * DAY;
    const h = (hours: number) => new Date(start + hours * HOUR);
    const lastResolve = t.resolves?.at(-1);
    const [row] = await db
      .insert(tickets)
      .values({
        subject: `${name} subject`,
        status: t.status,
        category: t.category ?? null,
        requesterId,
        assigneeId: t.assignee ?? null,
        custom: t.custom ?? {},
        firstResponseAt: t.firstResponseH !== undefined ? h(t.firstResponseH) : null,
        resolvedAt: lastResolve !== undefined ? h(lastResolve) : null,
        resolvedBy: t.resolvedBy ?? null,
        firstResponseDueAt: t.frDueH !== undefined ? h(t.frDueH) : null,
        resolutionDueAt: t.resDueH !== undefined ? h(t.resDueH) : null,
        createdAt: h(0),
        updatedAt: h(0),
      })
      .returning({ id: tickets.id });
    ids[name] = row.id;
    created[name] = start;
    const events: (typeof ticketEvents.$inferInsert)[] = [{ ticketId: row.id, type: "created", actorType: "system", createdAt: h(0) }];
    for (const r of t.resolves ?? []) events.push({ ticketId: row.id, type: "resolved", actorType: "user", createdAt: h(r) });
    if (t.reopenH !== undefined) events.push({ ticketId: row.id, type: "reopened", actorType: "user", createdAt: h(t.reopenH) });
    if (t.breachH !== undefined) {
      events.push({ ticketId: row.id, type: "sla_breached", actorType: "system", meta: { target: "first_response" }, createdAt: h(t.breachH) });
    }
    await db.insert(ticketEvents).values(events);
    if (t.agentReply) {
      await db.insert(messages).values({
        ticketId: row.id,
        channel: "email",
        direction: "out",
        visibility: "public",
        authorType: "agent",
        bodyText: "A person replied.",
        createdAt: h(1),
      });
    }
  }

  // ---------------------------------------------------------------------------

  it("computes the headline numbers exactly", async () => {
    const o = await reports.overview(admin, range);
    expect(o.created).toBe(6); // T1..T6; T7 is 40 days old
    expect(o.resolved).toBe(3);
    // First responses 0.5h, 1h, 2h, 3h: median halfway between 1h and 2h; p90 at 2.7 of 3 steps.
    expect(o.firstResponse).toEqual({ median: 5400, p90: 9720, n: 4 });
    // Resolutions 2h, 4h, 10h (T3's latest resolve).
    expect(o.resolution).toEqual({ median: 14400, p90: 31680, n: 3 });
    // T2 was resolved by the AI but a person also replied, so it isn't deflected.
    expect(o.deflection).toEqual({ numerator: 1, denominator: 3, rate: 1 / 3 });
    expect(o.reopen).toEqual({ numerator: 1, denominator: 3, rate: 1 / 3 });
    // First response: T1 and T6 met; T3 late; T5 never answered and overdue.
    expect(o.sla.firstResponse).toEqual({ numerator: 2, denominator: 4, rate: 0.5 });
    // Resolution: T1 met; T3 resolved after its due time.
    expect(o.sla.resolution).toEqual({ numerator: 1, denominator: 2, rate: 0.5 });
  });

  it("counts a moment at the start of the range but not at its end (from <= t < to, D101)", async () => {
    // T1: created at c, first response at c + 1h, resolved at c + 2h. No other ticket has anything within hours of these.
    const c = created.T1;
    const window = (from: number, to: number) => reports.overview(admin, { from: new Date(from).toISOString(), to: new Date(to).toISOString() });
    const MS = 1;
    for (const [moment, read] of [
      [c, (o: Awaited<ReturnType<typeof window>>) => o.created],
      [c + HOUR, (o: Awaited<ReturnType<typeof window>>) => o.firstResponse.n],
      [c + 2 * HOUR, (o: Awaited<ReturnType<typeof window>>) => o.resolved],
    ] as const) {
      expect(read(await window(moment, moment + HOUR)), "exactly at from").toBe(1);
      expect(read(await window(moment - HOUR, moment)), "exactly at to").toBe(0);
      expect(read(await window(moment + MS, moment + HOUR)), "1 ms after from").toBe(0);
      expect(read(await window(moment - HOUR, moment + MS)), "1 ms before to").toBe(1);
      expect(read(await window(moment - MS, moment + MS)), "a 2 ms window around it").toBe(1);
    }
  });

  it("says 'no data' (null), not 0%, when nothing qualifies", async () => {
    const empty = { from: new Date(now - 90 * DAY).toISOString(), to: new Date(now - 60 * DAY).toISOString() };
    const o = await reports.overview(admin, empty);
    expect(o.created).toBe(0);
    expect(o.deflection.rate).toBeNull();
    expect(o.sla.firstResponse.rate).toBeNull();
    expect(o.firstResponse).toEqual({ median: null, p90: null, n: 0 });
  });

  it("buckets the open backlog by age, ignoring the date range", async () => {
    const buckets = await reports.backlog(admin, range);
    expect(buckets.map((b) => [b.key, b.count])).toEqual([
      ["lt1", 1],
      ["d1to3", 1],
      ["d3to7", 1],
      ["gt7", 1],
    ]);
  });

  it("counts volume per day with no gaps", async () => {
    const tenDays = { from: new Date(now - 11 * DAY).toISOString(), to: new Date(now + HOUR).toISOString() };
    const v = await reports.volume(admin, tenDays);
    expect(v.interval).toBe("day");
    expect(v.points.reduce((s, p) => s + p.created, 0)).toBe(6);
    expect(v.points.reduce((s, p) => s + p.resolved, 0)).toBe(4); // T3 resolved twice
    for (let i = 1; i < v.points.length; i++) {
      expect(Date.parse(v.points[i].bucket) - Date.parse(v.points[i - 1].bucket)).toBe(DAY);
    }
    expect(v.points.length).toBeGreaterThanOrEqual(11);
    const long = await reports.volume(admin, { from: new Date(now - 100 * DAY).toISOString(), to: range.to });
    expect(long.interval).toBe("week");
    expect(long.points.reduce((s, p) => s + p.created, 0)).toBe(7);
  });

  it("shows workload per agent, with an Unassigned row", async () => {
    const rows = await reports.workload(admin, range);
    const by = Object.fromEntries(rows.map((r) => [r.name, [r.open, r.resolved]]));
    expect(by["Ava Agent"]).toEqual([1, 1]);
    expect(by["Ben Agent"]).toEqual([1, 0]);
    expect(by["Ada Admin"]).toEqual([0, 0]);
    expect(by.Unassigned).toEqual([2, 2]);
  });

  it("prices AI tokens per model and lists models without a price", async () => {
    const cost = await reports.aiCost(admin, range);
    const by = Object.fromEntries(cost.models.map((m) => [m.model, m]));
    expect(by["claude-haiku-5-5"]).toMatchObject({ runs: 2, inputTokens: 2000, outputTokens: 400 });
    expect(by["claude-haiku-5-5"].costUsd).toBeCloseTo(0.0004, 10);
    expect(by["claude-sonnet-5-5"].costUsd).toBeCloseTo(0.002, 10);
    expect(by["mock-model"].costUsd).toBeNull();
    expect(by["full-text search"]).toBeUndefined(); // no tokens, no cost
    expect(cost.totalUsd).toBeCloseTo(0.0024, 10);
    expect(cost.unpricedModels).toEqual(["mock-model"]);
  });

  it("breaks down by a built-in field", async () => {
    const b = await reports.breakdown(admin, { filters: range, groupBy: "category" });
    const by = Object.fromEntries(b.rows.map((r) => [r.label, r]));
    expect(by.Access).toMatchObject({ created: 2, resolved: 2, aiResolved: 1, open: 0 });
    expect(by.Hardware).toMatchObject({ created: 2, resolved: 1, open: 1, slaBreaches: 1, resolutionMedian: 36000 });
    expect(by.Network).toMatchObject({ created: 1, open: 1, slaBreaches: 1 });
    expect(by["(none)"]).toMatchObject({ created: 1, open: 2 }); // T6, plus T7 (open, created before the range)
    // SLA compliance per group: T1 met both; T3 missed both; T5 overdue; T6 met.
    expect(by.Access.slaFirstResponse).toEqual({ numerator: 1, denominator: 1, rate: 1 });
    expect(by.Hardware.slaFirstResponse).toEqual({ numerator: 0, denominator: 1, rate: 0 });
    expect(by.Hardware.slaResolution).toEqual({ numerator: 0, denominator: 1, rate: 0 });
    expect(by.Network.slaFirstResponse).toEqual({ numerator: 0, denominator: 1, rate: 0 });
    expect(by["(none)"].slaFirstResponse).toEqual({ numerator: 1, denominator: 1, rate: 1 });
    expect(by["(none)"].slaResolution.rate).toBeNull();
    expect(await reports.listReportCategories(admin)).toEqual(["Access", "Hardware", "Network"]);
  });

  it("breaks down by a custom dropdown with option labels, and by multi-select values (Rule 7)", async () => {
    const device = await reports.breakdown(admin, { filters: range, groupBy: "custom.device_type" });
    expect(device.groupLabel).toBe("Device type");
    const byDevice = Object.fromEntries(device.rows.map((r) => [r.label, r.created]));
    expect(byDevice).toMatchObject({ Laptop: 2, Phone: 1, "(none)": 3 });

    const apps = await reports.breakdown(admin, { filters: range, groupBy: "custom.affected_apps" });
    const byApp = Object.fromEntries(apps.rows.map((r) => [r.label, r.created]));
    expect(byApp).toMatchObject({ Teams: 2, Outlook: 1, "(none)": 4 });
  });

  it("breaks down by assignee with names", async () => {
    const b = await reports.breakdown(admin, { filters: range, groupBy: "assignee" });
    const by = Object.fromEntries(b.rows.map((r) => [r.label, r.created]));
    expect(by).toMatchObject({ "Ava Agent": 2, "Ben Agent": 1, Unassigned: 3 });
  });

  it("filters every report by any field", async () => {
    expect((await reports.overview(admin, { ...range, custom: { device_type: "laptop" } })).created).toBe(2);
    expect((await reports.overview(admin, { ...range, custom: { affected_apps: ["teams"] } })).created).toBe(2);
    expect((await reports.overview(admin, { ...range, assigneeId: ["none"] })).created).toBe(3);
    expect((await reports.overview(admin, { ...range, assigneeId: [agentA.id, "none"] })).created).toBe(5);
    expect((await reports.overview(admin, { ...range, category: ["Access"], status: ["resolved"] })).resolved).toBe(2);
  });

  it("rejects unknown fields and bad ranges", async () => {
    await expect(reports.overview(admin, { ...range, custom: { nope: "x" } })).rejects.toMatchObject({ name: "ValidationFailed" });
    await expect(reports.breakdown(admin, { filters: range, groupBy: "custom.nope" })).rejects.toMatchObject({ name: "ValidationFailed" });
    await expect(reports.breakdown(admin, { filters: range, groupBy: "subject" })).rejects.toMatchObject({ name: "ValidationFailed" });
    await expect(reports.overview(admin, { from: range.to, to: range.from })).rejects.toMatchObject({ name: "ValidationFailed" });
  });

  it("lets agents read reports and refuses requesters", async () => {
    await expect(reports.overview(userActor({ id: agentB.id, role: "agent" }), range)).resolves.toMatchObject({ created: 6 });
    await expect(reports.overview(userActor({ id: requesterId, role: "requester" }), range)).rejects.toMatchObject({ name: "Forbidden" });
  });

  it("answers the generic run() contract from the same numbers", async () => {
    const r = await reports.run(admin, { metric: "tickets_created", from: range.from, to: range.to, groupBy: "category" });
    expect(r.rows).toContainEqual({ group: "Access", value: 2 });
    const total = await reports.run(admin, { metric: "tickets_resolved", from: range.from, to: range.to });
    expect(total.rows).toEqual([{ group: null, value: 3 }]);
    await expect(reports.run(admin, { metric: "nope", from: range.from, to: range.to })).rejects.toMatchObject({ name: "ValidationFailed" });
  });

  // ---------------------------------------------------------------------------
  // The report builder. "Last 30 days" covers the same history as `range`.

  it("runs single-number reports for every metric", async () => {
    const total = async (metric: string) => (await reports.runReport(admin, { metric: metric as "tickets_created", chart: "number" })).total;
    expect(await total("tickets_created")).toEqual({ value: 6, n: 6 });
    expect(await total("tickets_resolved")).toEqual({ value: 3, n: 3 });
    expect(await total("tickets_open")).toEqual({ value: 4, n: 4 }); // T4, T5, T6 and T7 (a snapshot, so T7 counts)
    expect(await total("ai_resolved")).toEqual({ value: 1, n: 3 });
    expect(await total("ai_resolved_rate")).toEqual({ value: 1 / 3, n: 3 });
    expect(await total("reopen_rate")).toEqual({ value: 1 / 3, n: 3 });
    expect(await total("first_response_median")).toEqual({ value: 5400, n: 4 });
    expect(await total("first_response_p90")).toEqual({ value: 9720, n: 4 });
    expect(await total("resolution_p90")).toEqual({ value: 31680, n: 3 });
    expect(await total("sla_first_response_compliance")).toEqual({ value: 0.5, n: 4 });
    expect(await total("sla_resolution_compliance")).toEqual({ value: 0.5, n: 2 });
    expect(await total("sla_breaches")).toEqual({ value: 2, n: 2 });
    const cost = await reports.runReport(admin, { metric: "ai_cost", chart: "number" });
    expect(cost.total.value).toBeCloseTo(0.0024, 10);
    expect(cost.total.n).toBe(4); // runs with tokens
    expect(cost.unpricedModels).toEqual(["mock-model"]);
  });

  it("groups by any field, largest first, and folds the tail into Other", async () => {
    const all = await reports.runReport(admin, { metric: "tickets_created", chart: "bar", groupBy: "category" });
    expect(all.kind).toBe("grouped");
    expect(all.groupLabel).toBe("Category");
    expect(all.groups.map((g) => [g.label, g.value])).toEqual([
      ["Access", 2],
      ["Hardware", 2],
      ["Network", 1],
      ["(none)", 1], // ties are ordered by value, with "(none)" last
    ]);
    const top = await reports.runReport(admin, { metric: "tickets_created", chart: "bar", groupBy: "category", limit: 3 });
    expect(top.groups).toHaveLength(4);
    expect(top.groups.at(-1)).toMatchObject({ label: "Other", value: 1 });
    expect(top.groups.reduce((s, g) => s + (g.value ?? 0), 0)).toBe(6);

    // Medians of a group come from SQL, including the folded "Other" group.
    const times = await reports.runReport(admin, { metric: "resolution_median", chart: "bar", groupBy: "category" });
    expect(times.groups.find((g) => g.label === "Hardware")).toMatchObject({ value: 36000, n: 1 });
  });

  it("groups by date, number, agent and checkbox fields (Rule 7)", async () => {
    const created = async (groupBy: string) =>
      Object.fromEntries((await reports.runReport(admin, { metric: "tickets_created", chart: "bar", groupBy })).groups.map((g) => [g.label, g.value]));
    expect(await created("custom.renewal_date")).toEqual({ "Nov 2026": 2, "Jan 2027": 1, "(none)": 3 });
    expect(await created("custom.seats")).toEqual({ "5": 2, "12": 1, "(none)": 3 });
    expect(await created("custom.approver")).toEqual({ "Ava Agent": 1, "Ben Agent": 1, "(none)": 4 });
    expect(await created("custom.vip")).toEqual({ Yes: 1, No: 1, "(none)": 4 });
    // Month groups stay in calendar order rather than by size.
    const months = await reports.runReport(admin, { metric: "tickets_created", chart: "bar", groupBy: "custom.renewal_date" });
    expect(months.groups.map((g) => g.key)).toEqual(["2026-11", "2027-01", null]);
  });

  it("draws any metric over time, with empty buckets and one series per group", async () => {
    const daily = await reports.runReport(admin, { metric: "tickets_created", chart: "column", over: "day" });
    expect(daily.kind).toBe("series");
    expect(daily.points).toHaveLength(30);
    expect(daily.points.reduce((s, p) => s + (p.cells[0].value ?? 0), 0)).toBe(6);
    for (let i = 1; i < daily.points.length; i++) {
      expect(Date.parse(daily.points[i].bucket) - Date.parse(daily.points[i - 1].bucket)).toBe(DAY);
    }

    const byCategory = await reports.runReport(admin, { metric: "tickets_created", chart: "line", over: "week", groupBy: "category" });
    expect(byCategory.series.map((s) => s.label)).toEqual(["Access", "Hardware", "Network", "(none)"]);
    const sums = byCategory.series.map((_, i) => byCategory.points.reduce((s, p) => s + (p.cells[i].value ?? 0), 0));
    expect(sums).toEqual([2, 2, 1, 1]);

    // SLA breaches are counted per event; AI cost per run; rates have no value in an empty bucket.
    const breaches = await reports.runReport(admin, { metric: "sla_breaches", chart: "column", over: "week" });
    expect(breaches.points.reduce((s, p) => s + (p.cells[0].value ?? 0), 0)).toBe(2);
    const cost = await reports.runReport(admin, { metric: "ai_cost", chart: "column", over: "month" });
    expect(cost.points.reduce((s, p) => s + (p.cells[0].value ?? 0), 0)).toBeCloseTo(0.0024, 10);
    const rate = await reports.runReport(admin, { metric: "ai_resolved_rate", chart: "line", over: "day" });
    // T1, T2 and T3 were resolved on three different days (more than 24 hours apart).
    expect(rate.points.filter((p) => p.cells[0].value !== null)).toHaveLength(3);
  });

  it("leaves a time or rate with nothing to measure empty (null), while counts show 0", async () => {
    const median = await reports.runReport(admin, { metric: "resolution_median", chart: "line", over: "day" });
    const cells = median.points.map((p) => p.cells[0].value);
    // T1, T2 and T3 resolved on three different days: 2h, 4h and 10h. Every other day has no value, not 0h.
    expect(cells.filter((v) => v !== null).sort((a, b) => a! - b!)).toEqual([7200, 14400, 36000]);
    expect(cells.filter((v) => v === null)).toHaveLength(median.points.length - 3);
    expect(cells).not.toContain(0);

    // The same per group: a category with no resolves in a week is null for that week.
    const grouped = await reports.runReport(admin, { metric: "first_response_p90", chart: "line", over: "week", groupBy: "category" });
    const flat = grouped.points.flatMap((p) => p.cells.map((c) => c.value));
    expect(flat).toContain(null);
    expect(flat).not.toContain(0);

    // Counts are different: an empty day really is 0 tickets.
    const counts = await reports.runReport(admin, { metric: "tickets_resolved", chart: "column", over: "day" });
    expect(counts.points.map((p) => p.cells[0].value)).not.toContain(null);
    expect(counts.points.filter((p) => p.cells[0].value === 0)).toHaveLength(counts.points.length - 3);
  });

  it("buckets days in the organisation's time zone", async () => {
    const { getSetting, setSetting } = await import("@/lib/settings");
    const { dayIn } = await import("@/lib/reports/time");
    const org = await getSetting("org");
    await setSetting("org", { ...org, timezone: "Pacific/Auckland" });
    try {
      const daily = await reports.runReport(admin, { metric: "tickets_created", chart: "column", over: "day", range: { preset: "today" } });
      expect(daily.range.timeZone).toBe("Pacific/Auckland");
      expect(daily.range.fromDay).toBe(dayIn("Pacific/Auckland"));
      const t4Day = dayIn("Pacific/Auckland", created.T4);
      const today = daily.points.find((p) => p.bucket === t4Day);
      // T4 was created two hours ago: it's on "today" unless Auckland's midnight fell in between.
      if (t4Day === daily.range.fromDay) expect(today?.cells[0].value).toBe(1);
    } finally {
      await setSetting("org", org);
    }
  });

  it("refuses reports that can't run", async () => {
    await expect(reports.runReport(admin, { metric: "tickets_open", chart: "line", over: "day" })).rejects.toMatchObject({ name: "ValidationFailed" });
    await expect(reports.runReport(admin, { metric: "tickets_created", chart: "column", over: "day", range: { preset: "365d" } })).rejects.toMatchObject({
      name: "ValidationFailed",
    });
    await expect(reports.runReport(admin, { metric: "tickets_created", chart: "bar", groupBy: "custom.nope" })).rejects.toMatchObject({ name: "ValidationFailed" });
    await expect(reports.runReport(userActor({ id: requesterId, role: "requester" }), { metric: "tickets_created" })).rejects.toMatchObject({ name: "Forbidden" });
  });

  it("adds p90s and reopen rates to the breakdown", async () => {
    const b = await reports.breakdown(admin, { filters: range, groupBy: "category" });
    const hardware = b.rows.find((r) => r.label === "Hardware")!;
    expect(hardware.reopen).toEqual({ numerator: 1, denominator: 1, rate: 1 });
    expect(hardware.resolutionP90).toBe(36000);
    expect(hardware.firstResponseN).toBe(1);
    const o = await reports.overview(admin, range);
    expect(o.slaBreaches).toBe(2);
    const r = await reports.run(admin, { metric: "ai_resolved_rate", from: range.from, to: range.to });
    expect(r.rows).toEqual([{ group: null, value: 1 / 3 }]);
    await expect(reports.run(admin, { metric: "ai_cost", from: range.from, to: range.to })).rejects.toMatchObject({ name: "ValidationFailed" });
  });

  it("exposes reporting views that a read-only role can query, and nothing else", async () => {
    const flat = (await db.execute(
      (await import("drizzle-orm")).sql`select field_key, value_text, value_label from reporting.custom_fields_flat where ticket_id = ${ids.T1} order by field_key, value_text`,
    )) as unknown as { field_key: string; value_text: string; value_label: string }[];
    expect(flat).toEqual([
      { field_key: "affected_apps", value_text: "outlook", value_label: "Outlook" },
      { field_key: "affected_apps", value_text: "teams", value_label: "Teams" },
      { field_key: "device_type", value_text: "laptop", value_label: "Laptop" },
    ]);

    // The role from docs/reporting-views.md.
    const role = `unseat_reporting_${randomBytes(3).toString("hex")}`;
    const password = randomBytes(12).toString("hex");
    const dbName = new URL(temp.url).pathname.slice(1);
    const owner = postgres(temp.url, { max: 1, onnotice: () => {} });
    await owner.unsafe(`create role ${role} login password '${password}'`);
    await owner.unsafe(`grant connect on database ${dbName} to ${role}`);
    await owner.unsafe(`grant usage on schema reporting to ${role}`);
    await owner.unsafe(`grant select on all tables in schema reporting to ${role}`);
    const url = new URL(temp.url);
    url.username = role;
    url.password = password;
    const reader = postgres(url.toString(), { max: 1, onnotice: () => {} });
    try {
      const [count] = await reader`select count(*)::int as n from reporting.tickets`;
      expect(count.n).toBe(7);
      const [events] = await reader`select count(*)::int as n from reporting.ticket_events`;
      expect(events.n).toBeGreaterThan(7);
      await expect(reader`select email from public.users`).rejects.toThrow(/permission denied/);
      await expect(reader`select * from public.settings`).rejects.toThrow(/permission denied/);
      await expect(reader`update reporting.tickets set subject = 'x'`).rejects.toThrow(/permission denied|cannot update view/);
      await expect(reader`delete from reporting.ticket_events`).rejects.toThrow(/permission denied|cannot delete from view/);
    } finally {
      await reader.end();
      await owner.unsafe(`revoke all on all tables in schema reporting from ${role}`);
      await owner.unsafe(`revoke usage on schema reporting from ${role}`);
      await owner.unsafe(`revoke connect on database ${dbName} from ${role}`);
      await owner.unsafe(`drop role ${role}`);
      await owner.end();
    }
  });
});
