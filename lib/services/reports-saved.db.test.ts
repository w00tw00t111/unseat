// Saved reports and dashboards against a real Postgres: who can see and
// change what (private means private, admins included), sharing, copying,
// pinning, and the admin audit log for shared items.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, wallboardActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { adminEvents, users } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("saved reports and dashboards", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let saved: typeof import("./reports-saved");
  let admin: Actor;
  let ava: Actor;
  let ben: Actor;

  const byCategory = { metric: "tickets_created", groupBy: "category", chart: "bar" } as const;
  const number = { metric: "tickets_created", chart: "number" } as const;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    saved = await import("./reports-saved");
    db = (await import("@/lib/db/client")).getDb();
    const [a, b, adminRow] = await db
      .insert(users)
      .values([
        { email: "ava@acme-robotics.example", name: "Ava Agent", role: "agent" },
        { email: "ben@acme-robotics.example", name: "Ben Agent", role: "agent" },
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
      ])
      .returning({ id: users.id });
    ava = userActor({ id: a.id, role: "agent" });
    ben = userActor({ id: b.id, role: "agent" });
    admin = userActor({ id: adminRow.id, role: "admin" });
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  const auditFor = (entityId: string) => db.select().from(adminEvents).where(eq(adminEvents.entityId, entityId));

  it("keeps a private report to its creator, admins included", async () => {
    const r = await saved.createReport(ava, { name: "My queue", definition: byCategory });
    expect(r).toMatchObject({ visibility: "private", canEdit: true, canShare: false, createdBy: { name: "Ava Agent" } });
    // Defaults are filled in on the way in.
    expect(r.definition).toMatchObject({ v: 1, range: { preset: "30d" }, limit: 10 });

    await expect(saved.getReport(ben, { id: r.id })).rejects.toMatchObject({ code: "NotFound" });
    await expect(saved.getReport(admin, { id: r.id })).rejects.toMatchObject({ code: "NotFound" });
    await expect(saved.updateReport(admin, { id: r.id, name: "Mine now" })).rejects.toMatchObject({ code: "NotFound" });
    await expect(saved.deleteReport(ben, { id: r.id })).rejects.toMatchObject({ code: "NotFound" });
    await expect(saved.setReportVisibility(admin, { id: r.id, visibility: "shared" })).rejects.toMatchObject({ code: "NotFound" });

    expect((await saved.listReports(ava, { scope: "mine" })).items.map((i) => i.id)).toContain(r.id);
    expect((await saved.listReports(admin, { scope: "mine" })).items.map((i) => i.id)).not.toContain(r.id);
    expect((await saved.listReports(ben, { scope: "shared" })).items.map((i) => i.id)).not.toContain(r.id);

    const renamed = await saved.updateReport(ava, { id: r.id, name: "My queue by category", definition: { ...byCategory, limit: 5 } });
    expect(renamed).toMatchObject({ name: "My queue by category", definition: { limit: 5 } });
    // Private changes aren't admin business.
    expect(await auditFor(r.id)).toEqual([]);
  });

  it("refuses a definition that can't run, and someone who isn't a person", async () => {
    await expect(saved.createReport(ava, { name: "Broken", definition: { ...byCategory, groupBy: "custom.nope" } })).rejects.toMatchObject({ code: "ValidationFailed" });
    await expect(saved.createReport(ava, { name: "Bad chart", definition: { metric: "tickets_open", chart: "line", over: "day" } })).rejects.toMatchObject({ code: "ValidationFailed" });
    await expect(saved.createReport(ava, { name: "  ", definition: number })).rejects.toMatchObject({ code: "ValidationFailed" });
    await expect(saved.listReports(wallboardActor("00000000-0000-0000-0000-000000000000"), { scope: "shared" })).rejects.toMatchObject({ code: "Forbidden" });
  });

  it("lets only admins share, and audits every change to a shared report", async () => {
    await expect(saved.createReport(ava, { name: "Team view", definition: number, shared: true })).rejects.toMatchObject({ code: "Forbidden" });

    const r = await saved.createReport(admin, { name: "Team volume", definition: number, shared: true });
    expect(r).toMatchObject({ visibility: "shared", canEdit: true, canShare: true });
    // The team sees it, but agents can't change it.
    const seen = await saved.getReport(ava, { id: r.id });
    expect(seen).toMatchObject({ canEdit: false, canShare: false });
    await expect(saved.updateReport(ava, { id: r.id, name: "Ours" })).rejects.toMatchObject({ code: "Forbidden", message: expect.stringMatching(/copy/) });
    await expect(saved.deleteReport(ava, { id: r.id })).rejects.toMatchObject({ code: "Forbidden" });
    await expect(saved.setReportVisibility(ava, { id: r.id, visibility: "private" })).rejects.toMatchObject({ code: "Forbidden" });

    await saved.updateReport(admin, { id: r.id, description: "Everything created" });
    await saved.setReportVisibility(admin, { id: r.id, visibility: "private" });
    // Unshared, it's private to the admin who made it.
    await expect(saved.getReport(ava, { id: r.id })).rejects.toMatchObject({ code: "NotFound" });
    await saved.setReportVisibility(admin, { id: r.id, visibility: "shared" });
    await saved.deleteReport(admin, { id: r.id });

    const types = (await auditFor(r.id)).map((e) => e.type).sort();
    expect(types).toEqual(["report_created", "report_deleted", "report_shared", "report_unshared", "report_updated"].sort());
    expect((await auditFor(r.id)).every((e) => e.entity === "report" && e.actorId === admin.id)).toBe(true);
  });

  it("copies any visible report into a private one", async () => {
    const shared = await saved.createReport(admin, { name: "SLA by priority", definition: { metric: "sla_breaches", groupBy: "priority", chart: "bar" }, shared: true });
    const copy = await saved.copyReport(ava, { id: shared.id });
    expect(copy).toMatchObject({ name: "SLA by priority (copy)", visibility: "private", copiedFromId: shared.id, createdBy: { id: ava.id }, canEdit: true });
    expect(copy.definition).toEqual(shared.definition);
    // A long name still fits the 120-character limit.
    const long = await saved.createReport(ava, { name: "x".repeat(120), definition: number });
    expect((await saved.copyReport(ava, { id: long.id })).name).toHaveLength(120);
    // You can't copy what you can't see.
    await expect(saved.copyReport(ben, { id: copy.id })).rejects.toMatchObject({ code: "NotFound" });
  });

  it("runs a saved report, with a dashboard's range in place of its own", async () => {
    const r = await saved.createReport(ava, { name: "Last week", definition: { ...number, range: { preset: "7d" } } });
    const own = await saved.runSavedReport(ava, { id: r.id });
    expect(own.result.definition.range).toEqual({ preset: "7d" });
    expect(own.result.kind).toBe("single");
    const overridden = await saved.runSavedReport(ava, { id: r.id, rangePreset: "90d" });
    expect(overridden.result.definition.range).toEqual({ preset: "90d" });
    await expect(saved.runSavedReport(ben, { id: r.id })).rejects.toMatchObject({ code: "NotFound" });
  });

  it("pages lists by name with a cursor", async () => {
    for (const name of ["b-page", "a-page", "C-page"]) await saved.createReport(ben, { name, definition: number });
    const first = await saved.listReports(ben, { scope: "mine", limit: 2 });
    expect(first.items.map((i) => i.name)).toEqual(["a-page", "b-page"]);
    expect(first.nextCursor).not.toBeNull();
    const second = await saved.listReports(ben, { scope: "mine", limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((i) => i.name)).toEqual(["C-page"]);
    expect(second.nextCursor).toBeNull();
    // A garbled cursor starts from the top rather than failing.
    expect((await saved.listReports(ben, { scope: "mine", limit: 2, cursor: "not-a-cursor" })).items).toHaveLength(2);
  });

  it("builds a private dashboard: pin, resize, reorder, remove", async () => {
    const r1 = await saved.createReport(ava, { name: "Tile one", definition: number });
    const r2 = await saved.createReport(ava, { name: "Tile two", definition: byCategory });
    const r3 = await saved.createReport(ava, { name: "Tile three", definition: number });
    const d = await saved.createDashboard(ava, { name: "Morning check", range: "7d" });
    expect(d).toMatchObject({ visibility: "private", range: "7d", tileCount: 0 });

    await saved.addTile(ava, { dashboardId: d.id, reportId: r1.id });
    await saved.addTile(ava, { dashboardId: d.id, reportId: r2.id, size: "full" });
    let board = await saved.addTile(ava, { dashboardId: d.id, reportId: r3.id, size: "third" });
    expect(board.tiles.map((t) => [t.report?.name, t.size])).toEqual([
      ["Tile one", "half"],
      ["Tile two", "full"],
      ["Tile three", "third"],
    ]);
    await expect(saved.addTile(ava, { dashboardId: d.id, reportId: r1.id })).rejects.toMatchObject({ code: "Conflict" });

    const [, second, third] = board.tiles;
    board = await saved.updateTile(ava, { id: third.id, move: "up" });
    expect(board.tiles.map((t) => t.report?.name)).toEqual(["Tile one", "Tile three", "Tile two"]);
    // Moving past the end is a no-op.
    board = await saved.updateTile(ava, { id: second.id, move: "down" });
    expect(board.tiles.map((t) => t.report?.name)).toEqual(["Tile one", "Tile three", "Tile two"]);
    board = await saved.updateTile(ava, { id: second.id, size: "half" });
    expect(board.tiles.find((t) => t.id === second.id)?.size).toBe("half");
    board = await saved.removeTile(ava, { id: board.tiles[0].id });
    expect(board.tiles.map((t) => t.report?.name)).toEqual(["Tile three", "Tile two"]);

    // Someone else can't see it, or touch its tiles.
    await expect(saved.getDashboard(ben, { id: d.id })).rejects.toMatchObject({ code: "NotFound" });
    await expect(saved.getDashboard(admin, { id: d.id })).rejects.toMatchObject({ code: "NotFound" });
    await expect(saved.removeTile(ben, { id: board.tiles[0].id })).rejects.toMatchObject({ code: "NotFound" });
    // Ben can't pin his report onto Ava's dashboard, nor Ava's report onto his.
    const bens = await saved.createReport(ben, { name: "Ben's", definition: number });
    await expect(saved.addTile(ben, { dashboardId: d.id, reportId: bens.id })).rejects.toMatchObject({ code: "NotFound" });
    const bensBoard = await saved.createDashboard(ben, { name: "Ben's board" });
    await expect(saved.addTile(ben, { dashboardId: bensBoard.id, reportId: r1.id })).rejects.toMatchObject({ code: "NotFound" });

    // Deleting a report takes its tile with it.
    await saved.deleteReport(ava, { id: r2.id });
    expect((await saved.getDashboard(ava, { id: d.id })).tiles.map((t) => t.report?.name)).toEqual(["Tile three"]);
    expect((await saved.listDashboards(ava, { scope: "mine" })).items.find((i) => i.id === d.id)?.tileCount).toBe(1);
  });

  it("keeps private reports off shared dashboards", async () => {
    const mine = await saved.createReport(admin, { name: "Admin's private", definition: number });
    const team = await saved.createReport(admin, { name: "Team report", definition: number, shared: true });
    const board = await saved.createDashboard(admin, { name: "Team board", shared: true });

    await expect(saved.addTile(admin, { dashboardId: board.id, reportId: mine.id })).rejects.toMatchObject({ code: "Conflict" });
    await saved.addTile(admin, { dashboardId: board.id, reportId: team.id });
    // Agents can't change the team's dashboard.
    await expect(saved.addTile(ava, { dashboardId: board.id, reportId: team.id })).rejects.toMatchObject({ code: "Forbidden" });

    // A private dashboard with a private tile can't be shared until it's fixed.
    const draft = await saved.createDashboard(admin, { name: "Draft board" });
    await saved.addTile(admin, { dashboardId: draft.id, reportId: mine.id });
    await expect(saved.setDashboardVisibility(admin, { id: draft.id, visibility: "shared" })).rejects.toMatchObject({
      code: "Conflict",
      message: expect.stringContaining("Admin's private"),
    });
    await saved.setReportVisibility(admin, { id: mine.id, visibility: "shared" });
    expect(await saved.setDashboardVisibility(admin, { id: draft.id, visibility: "shared" })).toMatchObject({ visibility: "shared" });

    // A shared report pinned to a shared board, then unshared: the team sees a gap, not the report.
    await saved.addTile(admin, { dashboardId: board.id, reportId: mine.id });
    await saved.setReportVisibility(admin, { id: mine.id, visibility: "private" });
    const asAgent = await saved.getDashboard(ava, { id: board.id });
    expect(asAgent.tiles.map((t) => t.report?.name ?? null)).toEqual(["Team report", null]);
    expect(asAgent).toMatchObject({ canEdit: false });

    const audit = (await auditFor(board.id)).map((e) => e.type);
    expect(audit).toEqual(expect.arrayContaining(["dashboard_created", "dashboard_tile_added"]));
    expect((await auditFor(draft.id)).map((e) => e.type)).toEqual(["dashboard_shared"]);
  });

  it("copies a dashboard with only the reports the copier can see", async () => {
    const team = await saved.createReport(admin, { name: "Copy me", definition: number, shared: true });
    const board = await saved.createDashboard(admin, { name: "Ops", range: "30d", shared: true });
    await saved.addTile(admin, { dashboardId: board.id, reportId: team.id, size: "full" });
    const copy = await saved.copyDashboard(ava, { id: board.id, name: "My ops" });
    expect(copy).toMatchObject({ name: "My ops", visibility: "private", range: "30d", copiedFromId: board.id, tileCount: 1 });
    const full = await saved.getDashboard(ava, { id: copy.id });
    expect(full.tiles.map((t) => [t.report?.id, t.size])).toEqual([[team.id, "full"]]);
    // Ava may change her copy.
    expect(await saved.updateDashboard(ava, { id: copy.id, range: null })).toMatchObject({ range: null });
  });

  it("offers pin targets: your private dashboards, plus shared ones for admins", async () => {
    const avaTargets = await saved.listPinTargets(ava);
    expect(avaTargets.every((t) => t.visibility === "private")).toBe(true);
    expect(avaTargets.map((t) => t.name)).toContain("Morning check");
    const adminTargets = await saved.listPinTargets(admin);
    expect(adminTargets.map((t) => t.name)).toEqual(expect.arrayContaining(["Team board", "Ops"]));
    expect(adminTargets.map((t) => t.name)).not.toContain("Morning check");
  });
});
