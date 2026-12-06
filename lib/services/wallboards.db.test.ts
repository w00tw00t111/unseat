// TV wallboards against a real Postgres: the secret link (hashed, rotated,
// revoked, expired), what the link's actor may read, the numbers it shows,
// the rate limits (per board, and for failed lookups), and the admin audit log.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor, userActor, wallboardActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { adminEvents, messages, rateLimits, tickets, users, wallboards } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const HOUR = 3_600_000;

describe("wallboards", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let wb: typeof import("./wallboards");
  let admin: Actor;
  let agent: Actor;
  let agentId: string;
  let requesterId: string;
  // Midway through today (UTC, the default org time zone), and an hour before today began.
  const now = Date.now();
  const startOfToday = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const today = (fraction = 0.5) => new Date(startOfToday + (now - startOfToday) * fraction);
  const yesterday = new Date(startOfToday - HOUR);

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    wb = await import("./wallboards");
    db = (await import("@/lib/db/client")).getDb();
    await (await import("./fields")).save(systemActor(), { label: "Site", type: "dropdown", options: [{ label: "London" }, { label: "Leeds" }] });
    const [a, b, r] = await db
      .insert(users)
      .values([
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "ava@acme-robotics.example", name: "Ava Agent", role: "agent" },
        { email: "jordan@northwind.example", name: "Jordan Lee", role: "requester" },
      ])
      .returning({ id: users.id });
    admin = userActor({ id: a.id, role: "admin" });
    agent = userActor({ id: b.id, role: "agent" });
    agentId = b.id;
    requesterId = r.id;

    const t = (subject: string, v: Partial<typeof tickets.$inferInsert>) => ({ subject, requesterId, createdAt: yesterday, updatedAt: yesterday, ...v });
    const due = (h: number) => new Date(now + h * HOUR);
    const rows = await db
      .insert(tickets)
      .values([
        // A: new today, open, unassigned, urgent, London.
        t("Printer on fire", { status: "new", priority: "urgent", createdAt: today(), custom: { site: "london" } }),
        // B: open since yesterday, assigned, high, first-reply target passed with no reply: breached.
        t("VPN drops", { status: "open", priority: "high", assigneeId: agentId, firstResponseDueAt: due(-1), firstResponseWarnAt: due(-2) }),
        // C: waiting, normal, past 75% of its resolution time but not due: due soon.
        t("Laptop order", { status: "pending", assigneeId: agentId, firstResponseAt: yesterday, resolutionWarnAt: due(-1), resolutionDueAt: due(2), custom: { site: "leeds" } }),
        // D: arrived yesterday, first reply and resolve today, by the AI with no person replying.
        t("Reset my password", { status: "resolved", resolvedBy: "ai", resolvedAt: today(0.75), firstResponseAt: today(0.25) }),
        // E: resolved today by the AI, but a person also replied, so it isn't "resolved by AI".
        t("Shared mailbox", { status: "resolved", resolvedBy: "ai", resolvedAt: today(0.75) }),
        // F: resolved yesterday: not today.
        t("Old one", { status: "closed", resolvedBy: "agent", resolvedAt: yesterday }),
      ])
      .returning({ id: tickets.id });
    await db.insert(messages).values({ ticketId: rows[4].id, channel: "email", direction: "out", visibility: "public", authorType: "agent", bodyText: "Done." });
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

  const audit = (id: string) => db.select().from(adminEvents).where(eq(adminEvents.entityId, id));

  it("lets only admins make boards, and stores only a hash of the link", async () => {
    await expect(wb.createWallboard(agent, { name: "Team TV" })).rejects.toMatchObject({ code: "Forbidden" });
    const { wallboard, token } = await wb.createWallboard(admin, { name: "Team TV" });
    expect(token).toMatch(/^uw_[A-Za-z0-9_-]{32}$/);
    expect(wallboard).toMatchObject({ name: "Team TV", status: "active", refreshSeconds: 60, tiles: wb.DEFAULT_TILES, tokenPrefix: token.slice(0, 7) });
    const [row] = await db.select().from(wallboards).where(eq(wallboards.id, wallboard.id));
    expect(row.tokenHash).not.toContain(token.slice(3));
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    // The audit log never sees the token.
    const events = await audit(wallboard.id);
    expect(events.map((e) => e.type)).toEqual(["wallboard_created"]);
    expect(JSON.stringify(events)).not.toContain(token.slice(3));
    await expect(wb.listWallboards(agent)).rejects.toMatchObject({ code: "Forbidden" });
    expect((await wb.listWallboards(admin)).map((b) => b.id)).toContain(wallboard.id);
  });

  it("opens a board by its link, and nothing else", async () => {
    const { wallboard, token } = await wb.createWallboard(admin, { name: "Hall screen" });
    expect(await wb.resolveWallboardToken(token)).toEqual({ id: wallboard.id });
    expect((await wb.listWallboards(admin)).find((b) => b.id === wallboard.id)?.lastSeenAt).not.toBeNull();
    for (const bad of ["", "uw_short", `${token}x`, token.replace(/.$/, (c) => (c === "A" ? "B" : "A")), "../etc/passwd"]) {
      expect(await wb.resolveWallboardToken(bad), bad).toBeNull();
    }

    const screen = wallboardActor(wallboard.id);
    expect((await wb.wallboardData(screen, wallboard.id)).name).toBe("Hall screen");
    // The link's actor reads its own board only: not another board, not the live view, not reports.
    const other = await wb.createWallboard(admin, { name: "Other" });
    await expect(wb.wallboardData(screen, other.wallboard.id)).rejects.toMatchObject({ code: "Forbidden" });
    await expect(wb.liveBoard(screen)).rejects.toMatchObject({ code: "Forbidden" });
    await expect(wb.listWallboards(screen)).rejects.toMatchObject({ code: "Forbidden" });
    await expect((await import("./reports")).overview(screen, { from: yesterday.toISOString(), to: new Date(now).toISOString() })).rejects.toMatchObject({ code: "Forbidden" });
  });

  it("turns old links off when rotated, revoked or expired", async () => {
    const { wallboard, token } = await wb.createWallboard(admin, { name: "Rotating", expiresInDays: 7 });
    expect(wallboard.expiresAt).not.toBeNull();

    const rotated = await wb.rotateWallboardLink(admin, { id: wallboard.id });
    expect(rotated.token).not.toBe(token);
    expect(await wb.resolveWallboardToken(token)).toBeNull();
    expect(await wb.resolveWallboardToken(rotated.token)).toEqual({ id: wallboard.id });

    const revoked = await wb.revokeWallboard(admin, { id: wallboard.id });
    expect(revoked.status).toBe("revoked");
    expect(await wb.resolveWallboardToken(rotated.token)).toBeNull();
    // Even a link actor made before the revoke gets nothing more.
    await expect(wb.wallboardData(wallboardActor(wallboard.id), wallboard.id)).rejects.toMatchObject({ code: "NotFound" });

    // A new link turns it back on.
    const again = await wb.rotateWallboardLink(admin, { id: wallboard.id });
    expect(again.wallboard.status).toBe("active");
    await db.update(wallboards).set({ expiresAt: new Date(now - 1000) }).where(eq(wallboards.id, wallboard.id));
    expect(await wb.resolveWallboardToken(again.token)).toBeNull();
    expect((await wb.listWallboards(admin)).find((b) => b.id === wallboard.id)?.status).toBe("expired");

    expect((await audit(wallboard.id)).map((e) => e.type)).toEqual(
      expect.arrayContaining(["wallboard_created", "wallboard_link_rotated", "wallboard_revoked"]),
    );
    await expect(wb.rotateWallboardLink(agent, { id: wallboard.id })).rejects.toMatchObject({ code: "Forbidden" });
    await wb.deleteWallboard(admin, { id: wallboard.id });
    expect(await db.select().from(wallboards).where(eq(wallboards.id, wallboard.id))).toEqual([]);
  });

  it("counts the team's numbers exactly", async () => {
    const { wallboard } = await wb.createWallboard(admin, { name: "All", tiles: [...wb.WALLBOARD_TILES] });
    const data = await wb.wallboardData(wallboardActor(wallboard.id), wallboard.id);
    const value = (kind: string) => data.tiles.find((t) => t.kind === kind)?.value;
    expect(data.tiles.map((t) => t.kind)).toEqual([...wb.WALLBOARD_TILES]);
    expect(value("open_now")).toBe(3); // A, B, C
    expect(value("unassigned")).toBe(1); // A
    expect(value("new_today")).toBe(1); // A
    expect(value("resolved_today")).toBe(2); // D, E
    expect(value("ai_resolved_today")).toBe(1); // D (a person replied on E)
    expect(value("sla_breached")).toBe(1); // B
    expect(value("sla_soon")).toBe(1); // C
    // D is the only first reply sent today, so the median is its wait.
    expect(value("first_response_today")).toBeCloseTo((today(0.25).getTime() - yesterday.getTime()) / 1000, 0);
    // The oldest open ticket is B or C, which arrived an hour before midnight.
    expect(value("oldest_open")!).toBeGreaterThanOrEqual((now - yesterday.getTime()) / 1000 - 5);
    expect(data.tiles.find((t) => t.kind === "open_by_priority")?.groups).toEqual([
      { key: "urgent", label: "Urgent", value: 1 },
      { key: "high", label: "High", value: 1 },
      { key: "normal", label: "Normal", value: 1 },
      { key: "low", label: "Low", value: 0 },
    ]);
    // Totals only: no subjects, names or ids reach the screen.
    const text = JSON.stringify(data);
    for (const secret of ["Printer on fire", "VPN drops", "Ava Agent", "Jordan Lee", agentId, requesterId]) expect(text).not.toContain(secret);
  });

  it("applies the board's fixed filters, built-in and custom", async () => {
    const { wallboard } = await wb.createWallboard(admin, { name: "London urgent", tiles: ["open_now", "new_today"], filters: { custom: { site: "london" } } });
    const data = await wb.wallboardData(wallboardActor(wallboard.id), wallboard.id);
    expect(data.tiles.map((t) => [t.kind, t.value])).toEqual([["open_now", 1], ["new_today", 1]]);
    const high = await wb.updateWallboard(admin, { id: wallboard.id, filters: { priority: ["high"] }, refreshSeconds: 120 });
    expect(high).toMatchObject({ refreshSeconds: 120, filters: { priority: ["high"] } });
    expect((await wb.wallboardData(wallboardActor(wallboard.id), wallboard.id)).tiles.map((t) => t.value)).toEqual([1, 0]);

    await expect(wb.updateWallboard(admin, { id: wallboard.id, filters: { custom: { nope: "x" } } })).rejects.toMatchObject({ code: "ValidationFailed" });
    // Filters are a fixed set: no status, nothing unknown.
    await expect(wb.updateWallboard(admin, { id: wallboard.id, filters: { status: ["open"] } as never })).rejects.toMatchObject({ code: "ValidationFailed" });
    await expect(wb.createWallboard(admin, { name: "Bad", refreshSeconds: 5 })).rejects.toMatchObject({ code: "ValidationFailed" });
    await expect(wb.createWallboard(admin, { name: "Bad", tiles: [] })).rejects.toMatchObject({ code: "ValidationFailed" });
  });

  it("shows staff every number on the live board, and nobody else", async () => {
    const live = await wb.liveBoard(agent);
    expect(live.tiles).toHaveLength(wb.WALLBOARD_TILES.length);
    expect(live.tiles.find((t) => t.kind === "open_now")?.value).toBe(3);
    await expect(wb.liveBoard(userActor({ id: requesterId, role: "requester" }))).rejects.toMatchObject({ code: "Forbidden" });
  });

  it("rate-limits each working link in its own bucket", async () => {
    const a = await wb.createWallboard(admin, { name: "Limit A" });
    const b = await wb.createWallboard(admin, { name: "Limit B" });
    const ip = "203.0.113.20";
    for (let i = 0; i < wb.WALLBOARD_LIMITS.perBoard; i++) expect(await wb.openWallboardLink(a.token, ip)).toEqual({ status: "ok", id: a.wallboard.id });
    expect(await wb.openWallboardLink(a.token, ip)).toEqual({ status: "rate_limited" });
    // Another board, even from the same address, isn't affected; nor are failed lookups from it.
    expect(await wb.openWallboardLink(b.token, ip)).toEqual({ status: "ok", id: b.wallboard.id });
    expect(await wb.openWallboardLink("uw_" + "x".repeat(32), ip)).toEqual({ status: "not_found" });
    // A new link starts a fresh bucket.
    const rotated = await wb.rotateWallboardLink(admin, { id: a.wallboard.id });
    expect(await wb.openWallboardLink(rotated.token, ip)).toEqual({ status: "ok", id: a.wallboard.id });
    // The bucket key never holds the token.
    const keys = (await db.select({ key: rateLimits.key }).from(rateLimits)).map((r) => r.key).join(" ");
    expect(keys).not.toContain(a.token.slice(3));
    expect(keys).not.toContain(rotated.token.slice(3));
  });

  it("limits failed lookups per address, without blocking working links", async () => {
    const good = await wb.createWallboard(admin, { name: "Limit C" });
    const ip = "203.0.113.30";
    const guess = (i: number) => `uw_${String(i).padStart(32, "g")}`;
    for (let i = 0; i < wb.WALLBOARD_LIMITS.failedPerAddress; i++) expect(await wb.openWallboardLink(guess(i), ip)).toEqual({ status: "not_found" });
    expect(await wb.openWallboardLink(guess(999), ip)).toEqual({ status: "rate_limited" });
    // Revoked links count as failed lookups too.
    const revoked = await wb.createWallboard(admin, { name: "Limit D" });
    await wb.revokeWallboard(admin, { id: revoked.wallboard.id });
    expect(await wb.openWallboardLink(revoked.token, ip)).toEqual({ status: "rate_limited" });
    // Another address is unaffected, and a working link from the guessing address still opens.
    expect(await wb.openWallboardLink(guess(1), "203.0.113.31")).toEqual({ status: "not_found" });
    expect(await wb.openWallboardLink(good.token, ip)).toEqual({ status: "ok", id: good.wallboard.id });
  });

  it("shares one failed-lookup bucket when there's no trusted address, without blocking working links", async () => {
    const good = await wb.createWallboard(admin, { name: "Limit E" });
    for (let i = 0; i < wb.WALLBOARD_LIMITS.failedOverall; i++) expect(await wb.openWallboardLink(`bad-${i}`, null)).toEqual({ status: "not_found" });
    expect(await wb.openWallboardLink("bad-again", null)).toEqual({ status: "rate_limited" });
    // Working links carry on, and addresses that are known have their own buckets.
    expect(await wb.openWallboardLink(good.token, null)).toEqual({ status: "ok", id: good.wallboard.id });
    expect(await wb.openWallboardLink("bad", "203.0.113.40")).toEqual({ status: "not_found" });
  });
});
