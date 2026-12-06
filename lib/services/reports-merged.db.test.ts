// Merged tickets in the reports (v1.3), against a real Postgres. A merged
// ticket is a duplicate, so per-ticket metrics leave it out unless "Include
// merged tickets" (or "Is merged") asks for it; SLA breaches and AI cost on
// it still count, and merges get their own metric. Merged tickets are made
// here by setting merged_into_id and writing merged_into events directly.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { aiRuns, teamMembers, teams, ticketEvents, ticketLinks, ticketMerges, tickets, users } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const MINUTE = 60_000;
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

describe("reports: merged tickets", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let reports: typeof import("./reports");
  let admin: Actor;
  let agent: Actor;
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * MINUTE);
  const range = { from: new Date(now - 2 * 86_400_000).toISOString(), to: new Date(now + MINUTE).toISOString() };
  const ids: Record<string, string> = {};
  const numbers: Record<string, number> = {};

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    reports = await import("./reports");
    db = (await import("@/lib/db/client")).getDb();

    const [ad, ag, rq] = await db
      .insert(users)
      .values([
        { email: "admin@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "ava@acme-robotics.example", name: "Ava Agent", role: "agent" },
        { email: "jordan@northwind.example", name: "Jordan Lee", role: "requester" },
      ])
      .returning({ id: users.id });
    admin = userActor({ id: ad.id, role: "admin" });
    agent = userActor({ id: ag.id, role: "agent" });
    // Ava is in the default department only; "HR" holds a ticket she can't see (D171).
    const [hr] = await db.insert(teams).values({ name: "HR" }).returning({ id: teams.id });
    await db.insert(teamMembers).values({ teamId: DEFAULT_TEAM, userId: ag.id });

    const base = { requesterId: rq.id, teamId: DEFAULT_TEAM, createdAt: ago(60) };
    const rows = await db
      .insert(tickets)
      .values([
        // The primary: open, its first response on time.
        { ...base, subject: "Printer offline", status: "open", firstResponseAt: ago(50), firstResponseDueAt: ago(30) },
        // Merged into it: closed, it breached its first response target before the merge.
        { ...base, subject: "Printer down", status: "closed", firstResponseDueAt: ago(40), firstResponseBreached: true },
        // Merged into it after being resolved: must not count as resolved.
        { ...base, subject: "Printer broken", status: "closed", resolvedAt: ago(20), firstResponseAt: ago(30) },
        // Merged, then unmerged: a normal ticket again.
        { ...base, subject: "Printer jam", status: "open" },
        // Split off the primary.
        { ...base, subject: "Toner order", status: "open", createdVia: "split" as const },
        // An ordinary resolved ticket.
        { ...base, subject: "VPN", status: "resolved", resolvedAt: ago(10), resolvedBy: "agent" as const },
        // In HR, which the agent can't see.
        { ...base, subject: "Payroll", status: "open", teamId: hr.id },
      ])
      .returning({ id: tickets.id, number: tickets.number });
    ["primary", "s1", "s2", "unmerged", "split", "resolved", "hidden"].forEach((key, i) => {
      ids[key] = rows[i].id;
      numbers[key] = rows[i].number;
    });
    await db.execute(sql`update tickets set merged_into_id = ${ids.primary}, merged_at = ${ago(5).toISOString()}::timestamptz
      where id in (${ids.s1}, ${ids.s2})`);

    const event = (key: string, type: (typeof ticketEvents.$inferInsert)["type"], at: Date) => ({ ticketId: ids[key], type, actorType: "user" as const, createdAt: at });
    await db.insert(ticketEvents).values([
      ...Object.keys(ids).map((key) => event(key, "created", ago(60))),
      event("resolved", "resolved", ago(10)),
      event("s2", "resolved", ago(20)),
      event("primary", "sla_breached", ago(25)),
      event("s1", "sla_breached", ago(40)),
      event("s1", "merged_into", ago(5)),
      event("s2", "merged_into", ago(5)),
      event("primary", "merged", ago(5)),
      event("unmerged", "merged_into", ago(15)),
      event("unmerged", "unmerged", ago(12)),
    ]);
    // AI spent money on the duplicate before it was merged.
    await db.insert(aiRuns).values({ ticketId: ids.s1, step: "triage", provider: "openai", model: "gpt-unpriced-test", inputTokens: 100, outputTokens: 10, status: "ok", createdAt: ago(55) });

    // A merge record and links, for the reporting views.
    await db.insert(ticketMerges).values({
      primaryId: ids.primary,
      secondaryId: ids.s1,
      actorType: "user",
      actorId: ad.id,
      addedRecipients: ["jordan@northwind.example"],
      movedMessageIds: ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"],
    });
    await db.insert(ticketLinks).values({ sourceId: ids.s1, targetId: ids.primary, type: "merged_into", createdByType: "user", createdBy: ad.id });
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  it("leaves merged tickets out of every per-ticket number, and counts merges and splits", async () => {
    const o = await reports.overview(admin, range);
    // primary, unmerged, split, resolved, hidden: not the two merged duplicates.
    expect(o.created).toBe(5);
    expect(o.merged).toBe(2);
    expect(o.split).toBe(1);
    // The duplicate resolved before its merge doesn't count.
    expect(o.resolved).toBe(1);
    // Compliance leaves the merged duplicate out of both sides...
    expect(o.sla.firstResponse).toMatchObject({ numerator: 1, denominator: 1 });
    // ...but its breach really happened, so the breach count keeps it.
    expect(o.slaBreaches).toBe(2);
  });

  it("includes merged tickets with Include merged tickets, and only them with Is merged", async () => {
    const all = await reports.overview(admin, { ...range, includeMerged: true });
    expect(all.created).toBe(7);
    expect(all.resolved).toBe(2);
    expect(all.sla.firstResponse).toMatchObject({ numerator: 1, denominator: 2 });
    expect(all.merged).toBe(2);
    expect(all.slaBreaches).toBe(2);

    const only = await reports.overview(admin, { ...range, isMerged: true });
    expect(only.created).toBe(2);
    expect(only.merged).toBe(2);
    expect(only.slaBreaches).toBe(1);

    const none = await reports.overview(admin, { ...range, isMerged: false });
    expect(none.created).toBe(5);
    // An explicit "not merged" filter also drops what happened on merged tickets.
    expect(none.merged).toBe(0);
    expect(none.slaBreaches).toBe(1);
  });

  it("applies the same rule to volume, backlog, workload and AI cost", async () => {
    const total = (v: { points: { created: number; resolved: number }[] }, k: "created" | "resolved") => v.points.reduce((s, p) => s + p[k], 0);
    const volume = await reports.volume(admin, range);
    expect(total(volume, "created")).toBe(5);
    expect(total(volume, "resolved")).toBe(1);
    const raw = await reports.volume(admin, { ...range, includeMerged: true });
    expect(total(raw, "created")).toBe(7);
    expect(total(raw, "resolved")).toBe(2);
    expect((await reports.aiCost(admin, range)).models.map((m) => m.runs)).toEqual([1]);
    expect((await reports.aiCost(admin, { ...range, isMerged: false })).models).toEqual([]);
    const resolvedBy = (rows: { resolved: number }[]) => rows.reduce((s, r) => s + r.resolved, 0);
    expect(resolvedBy(await reports.workload(admin, range))).toBe(1);
    expect(resolvedBy(await reports.workload(admin, { ...range, includeMerged: true }))).toBe(2);
  });

  it("offers Tickets merged and Tickets split in the builder, and Is merged as a split", async () => {
    const merged = await reports.runReport(admin, { metric: "tickets_merged", range: { preset: "7d" } });
    expect(merged.total.value).toBe(2);
    const overTime = await reports.runReport(admin, { metric: "tickets_merged", range: { preset: "7d" }, over: "day", chart: "column" });
    expect(overTime.points.reduce((s, p) => s + (p.cells[0].value ?? 0), 0)).toBe(2);
    expect((await reports.runReport(admin, { metric: "tickets_split", range: { preset: "7d" } })).total.value).toBe(1);

    const created = await reports.runReport(admin, { metric: "tickets_created", range: { preset: "7d" } });
    expect(created.total.value).toBe(5);
    // A saved report stores the toggle in its definition.
    const raw = await reports.runReport(admin, { metric: "tickets_created", range: { preset: "7d" }, filters: { includeMerged: true }, groupBy: "is_merged", chart: "bar" });
    expect(raw.definition.filters.includeMerged).toBe(true);
    expect(raw.total.value).toBe(7);
    expect(Object.fromEntries(raw.groups.map((g) => [g.label, g.value]))).toEqual({ No: 5, Yes: 2 });

    // Breakdown by Is merged: merges sit on the merged tickets' row.
    const byMerged = await reports.breakdown(admin, { filters: range, groupBy: "is_merged" });
    const yes = byMerged.rows.find((r) => r.group === "true")!;
    expect(yes).toMatchObject({ created: 0, merged: 2, slaBreaches: 1 });

    // The v1.5 contract takes the same filters.
    expect((await reports.run(admin, { metric: "tickets_created", ...range, filters: { includeMerged: true } })).rows[0].value).toBe(7);
    expect((await reports.run(admin, { metric: "tickets_merged", ...range })).rows[0].value).toBe(2);
  });

  it("keeps department scoping (D171) with merged tickets in or out", async () => {
    expect((await reports.overview(agent, range)).created).toBe(4);
    expect((await reports.overview(agent, { ...range, includeMerged: true })).created).toBe(6);
    expect((await reports.overview(agent, range)).merged).toBe(2);
  });

  it("keeps merged tickets off a wallboard unless the board asks for them", async () => {
    const wb = await import("./wallboards");
    const newToday = async (filters: Record<string, unknown>) => {
      const { wallboard } = await wb.createWallboard(admin, { name: `Board ${JSON.stringify(filters)}`, tiles: ["new_today"], filters });
      return (await wb.previewWallboard(admin, { id: wallboard.id })).tiles[0].value;
    };
    // Every fixture ticket arrived an hour ago, so (outside the first hour of the day) all of them are "today".
    if (new Date(now).getUTCHours() >= 1) {
      expect(await newToday({})).toBe(5);
      expect(await newToday({ includeMerged: true })).toBe(7);
      expect(await newToday({ isMerged: true })).toBe(2);
    }
    expect(wb.WallboardFiltersInput.safeParse({ includeMerged: true }).success).toBe(true);
  });

  it("exposes the new columns and views, with no personal data in links and merges", async () => {
    const [s1] = (await db.execute(sql`select merged_into_id, merged_into_number, merged_at, is_merged, created_via
      from reporting.tickets where id = ${ids.s1}`)) as unknown as Record<string, unknown>[];
    expect(s1).toMatchObject({ merged_into_id: ids.primary, merged_into_number: numbers.primary, is_merged: true, created_via: "email" });
    expect(s1.merged_at).not.toBeNull();
    const [split] = (await db.execute(sql`select is_merged, created_via from reporting.tickets where id = ${ids.split}`)) as unknown as Record<string, unknown>[];
    expect(split).toEqual({ is_merged: false, created_via: "split" });

    const columns = async (view: string) =>
      ((await db.execute(sql`select column_name from information_schema.columns where table_schema = 'reporting' and table_name = ${view} order by ordinal_position`)) as unknown as {
        column_name: string;
      }[]).map((c) => c.column_name);
    // The merge columns stay together, in this order, in reporting.tickets (views
    // are a contract). Reporting v2 recreated the view and added columns after them.
    const ticketColumns = await columns("tickets");
    const mergeStart = ticketColumns.indexOf("merged_into_id");
    expect(ticketColumns.slice(mergeStart, mergeStart + 5)).toEqual(["merged_into_id", "merged_into_number", "merged_at", "is_merged", "created_via"]);
    expect(await columns("ticket_links")).toEqual(["id", "source_id", "source_number", "target_id", "target_number", "type", "created_by_type", "created_at", "removed_at"]);
    expect(await columns("ticket_merges")).toEqual(["id", "primary_id", "secondary_id", "actor_type", "from_ai_suggestion", "moved_message_count", "created_at", "unmerged_at"]);
    for (const view of ["ticket_links", "ticket_merges"]) {
      expect((await columns(view)).filter((c) => /name|email|address|recipient|actor_id|created_by$/.test(c))).toEqual([]);
    }

    const [merge] = (await db.execute(sql`select * from reporting.ticket_merges`)) as unknown as Record<string, unknown>[];
    expect(merge).toMatchObject({ primary_id: ids.primary, secondary_id: ids.s1, actor_type: "user", from_ai_suggestion: false, moved_message_count: 2, unmerged_at: null });
    expect(JSON.stringify(merge)).not.toContain("northwind");
    const [link] = (await db.execute(sql`select * from reporting.ticket_links`)) as unknown as Record<string, unknown>[];
    expect(link).toMatchObject({ source_number: numbers.s1, target_number: numbers.primary, type: "merged_into", removed_at: null });
  });
});
