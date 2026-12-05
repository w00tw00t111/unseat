// Reports against a real Postgres, with a small hand-built history whose
// right answers are worked out below, so every metric is checked against an
// exact number (medians and p90s included). Also checks the reporting views
// and the read-only role from docs/reporting-views.md.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import postgres from "postgres";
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
