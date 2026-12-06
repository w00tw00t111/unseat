// Saved ticket views against a real Postgres: who sees and changes which
// view, "$me" for each viewer, "$daysAgo" at its boundary, personal order,
// hidden and default views, archived fields, and the sidebar counts.
//
// Set VIEWS_TIMING=1 to also time the counts over 10,000 extra tickets.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiActor, systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { adminEvents, fieldDefinitions, runbooks, teamMembers, teams, tickets, ticketViewPrefs, ticketViews, users } from "@/lib/db/schema";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DAY = 24 * 60 * 60 * 1000;
const OPEN = { field: "status", op: "in", value: ["new", "open", "pending"] } as const;
const DESK = "00000000-0000-4000-8000-00000000c001";
const MINE = { field: "assignee", op: "eq", value: { $me: true } } as const;

describe("views service", { timeout: 300_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let svc: typeof import("./views");
  let kim: Actor;
  let leo: Actor;
  let ada: Actor; // an admin
  let requesterId: string;
  let leoId: string;

  /** Ticket ids a view (or conditions) lists for this person. */
  async function listed(actor: Actor, input: Parameters<typeof svc.ticketFilterForView>[1], now?: Date): Promise<string[]> {
    const { where } = await svc.ticketFilterForView(actor, input, now);
    const rows = await db.select({ subject: tickets.subject }).from(tickets).where(where).orderBy(tickets.subject);
    return rows.map((r) => r.subject);
  }

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    svc = await import("./views");
    db = (await import("@/lib/db/client")).getDb();

    const [k, l, a, r] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "leo@acme-robotics.example", name: "Leo Agent", role: "agent" },
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "pat@example.com", name: "Pat Customer", role: "requester" },
      ])
      .returning();
    kim = userActor({ id: k.id, role: "agent" });
    leo = userActor({ id: l.id, role: "agent" });
    ada = userActor({ id: a.id, role: "admin" });
    requesterId = r.id;
    leoId = l.id;
    // Both agents work the default department, where every ticket below lands.
    await db.insert(teamMembers).values([k, l].map((u) => ({ teamId: DESK, userId: u.id })));

    await db.insert(fieldDefinitions).values([
      { key: "device_type", label: "Device type", type: "dropdown", options: [{ value: "laptop", label: "Laptop" }, { value: "phone", label: "Phone" }] },
    ]);
    const now = Date.now();
    const ticketRows: (typeof tickets.$inferInsert)[] = [
      { subject: "Kim open", status: "open", assigneeId: k.id, requesterId: r.id, custom: { device_type: "laptop" } },
      { subject: "Kim resolved", status: "resolved", assigneeId: k.id, requesterId: r.id },
      { subject: "Leo pending", status: "pending", assigneeId: l.id, requesterId: r.id, custom: { device_type: "phone" } },
      { subject: "Unassigned new", status: "new", requesterId: r.id, priority: "urgent", createdAt: new Date(now - 50 * DAY) },
      { subject: "Unassigned closed", status: "closed", requesterId: r.id },
      {
        subject: "Leo breaching",
        status: "open",
        assigneeId: l.id,
        requesterId: r.id,
        firstResponseDueAt: new Date(now + 60 * 60 * 1000),
        firstResponseWarnAt: new Date(now - 60 * 1000),
      },
    ];
    await db.insert(tickets).values(ticketRows.map((t) => ({ ...t, teamId: DESK })));
  }, 180_000);

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
  }, 60_000);

  describe("built-in views (migrations 0012, 0014 and 0015)", () => {
    it("are valid conditions, shared with everyone, and list what their names say", async () => {
      const { ConditionsSchema, validateConditions } = await import("@/lib/workflows/conditions");
      const { loadFieldCatalog } = await import("./workflows");
      const catalog = await loadFieldCatalog();
      const rows = await db.select().from(ticketViews).where(sql`${ticketViews.createdBy} is null`).orderBy(ticketViews.position);
      expect(rows.map((r) => r.name)).toEqual(["All open", "My open tickets", "Unassigned", "Breaching soon", "My departments' unassigned", "Runbooks"]);
      for (const row of rows) {
        const parsed = ConditionsSchema.parse(row.conditions);
        expect(validateConditions(parsed, catalog)).toEqual([]);
        expect(row).toMatchObject({ visibility: "shared", sort: {} });
      }
      const byName = Object.fromEntries(rows.map((r) => [r.name, r.id]));
      expect(await listed(kim, { viewId: byName["My open tickets"] })).toEqual(["Kim open"]);
      expect(await listed(kim, { viewId: byName["Unassigned"] })).toEqual(["Unassigned new"]);
      expect(await listed(kim, { viewId: byName["Breaching soon"] })).toEqual(["Leo breaching"]);
      expect(await listed(kim, { viewId: byName["All open"] })).toEqual(["Kim open", "Leo breaching", "Leo pending", "Unassigned new"]);
      // Kim is in the default department, where every fixture ticket is.
      expect(await listed(kim, { viewId: byName["My departments' unassigned"] })).toEqual(["Unassigned new"]);
      // No runbooks among the fixtures (the next test adds some).
      expect(await listed(kim, { viewId: byName["Runbooks"] })).toEqual([]);
      expect((await svc.listViews(kim)).slice(0, 4).map((v) => v.name)).toEqual(["All open", "My open tickets", "Unassigned", "Breaching soon"]);
    });

    it("Runbooks (0015) lists requested and running runbooks, not finished ones or any task, and keeps a confidential one to who's named on it", async () => {
      const [view] = await db.select().from(ticketViews).where(and(sql`${ticketViews.createdBy} is null`, eq(ticketViews.name, "Runbooks")));
      // One runbook ticket per state, plus a confidential running one that Leo runs.
      const parentStatus = { requested: "new", active: "open", complete: "resolved", cancelled: "closed" } as const;
      const made: Record<string, string> = {};
      const states = [["requested", false], ["active", false], ["complete", false], ["cancelled", false], ["active", true]] as const;
      for (const [state, confidential] of states) {
        const subject = `RBV ${state}${confidential ? " confidential" : ""}`;
        const [parent] = await db
          .insert(tickets)
          .values({ subject, status: parentStatus[state], requesterId, teamId: DESK, confidential, assigneeId: confidential ? leoId : null, createdVia: "runbook" })
          .returning();
        const [rb] = await db.insert(runbooks).values({ ticketId: parent.id, kind: "offboarding", state, subject: { name: subject }, anchorDate: "2027-01-11" }).returning();
        await db.update(tickets).set({ runbookId: rb.id }).where(eq(tickets.id, parent.id));
        // Every runbook has an open and a done task, in the same department.
        await db.insert(tickets).values([
          { subject: `${subject} task open`, status: "open", requesterId, teamId: DESK, confidential, runbookId: rb.id, taskKey: "open_task", createdVia: "runbook" },
          { subject: `${subject} task done`, status: "resolved", requesterId, teamId: DESK, confidential, runbookId: rb.id, taskKey: "done_task", createdVia: "runbook" },
        ]);
        made[subject] = rb.id;
      }
      const count = async (actor: Actor) => (await svc.countViews(actor)).find((c) => c.viewId === view.id)?.count;

      // Kim (same department, not named on the confidential one).
      expect(await listed(kim, { viewId: view.id })).toEqual(["RBV active", "RBV requested"]);
      expect(await count(kim)).toBe(2);
      // Leo runs the confidential one, so he sees it too; an admin sees everything.
      expect(await listed(leo, { viewId: view.id })).toEqual(["RBV active", "RBV active confidential", "RBV requested"]);
      expect(await count(leo)).toBe(3);
      expect(await listed(ada, { viewId: view.id })).toEqual(["RBV active", "RBV active confidential", "RBV requested"]);
      expect(await count(ada)).toBe(3);
      // The confidential runbook's tasks are hidden from Kim even when asked for.
      const kimTasks = await listed(kim, { conditions: { all: [{ field: "is_runbook_task", op: "eq", value: true }] } });
      expect(kimTasks.filter((s) => s.includes("confidential"))).toEqual([]);
      expect(kimTasks).toContain("RBV active task open");

      // Clean up so the other tests' lists stay as they were.
      await db.delete(tickets).where(sql`${tickets.subject} like 'RBV %'`);
      expect(await db.select().from(runbooks).where(inArray(runbooks.id, Object.values(made)))).toEqual([]);
    });
  });

  describe("who sees what", () => {
    let kimsView: string;

    it("keeps a private view to its creator, admins included", async () => {
      kimsView = (await svc.createView(kim, { name: "My open", conditions: { all: [OPEN, MINE] } })).id;
      expect((await svc.listViews(kim)).map((v) => v.name)).toContain("My open");
      for (const other of [leo, ada]) {
        expect((await svc.listViews(other)).map((v) => v.id)).not.toContain(kimsView);
        await expect(svc.getView(other, { id: kimsView })).rejects.toBeInstanceOf(NotFound);
        await expect(svc.updateView(other, { id: kimsView, name: "Mine now" })).rejects.toBeInstanceOf(NotFound);
        await expect(svc.deleteView(other, { id: kimsView })).rejects.toBeInstanceOf(NotFound);
        await expect(svc.ticketFilterForView(other, { viewId: kimsView })).rejects.toBeInstanceOf(NotFound);
        await expect(svc.copyView(other, { id: kimsView })).rejects.toBeInstanceOf(NotFound);
      }
      // Even sharing needs to see it first.
      await expect(svc.setViewVisibility(ada, { id: kimsView, visibility: "shared" })).rejects.toBeInstanceOf(NotFound);
    });

    it("lets only admins make, change and delete shared views", async () => {
      await expect(svc.createView(kim, { name: "Team", conditions: { all: [OPEN] }, shared: true })).rejects.toBeInstanceOf(Forbidden);
      const shared = await svc.createView(ada, { name: "Everything open", conditions: { all: [OPEN] }, shared: true });
      expect(shared).toMatchObject({ visibility: "shared", canEdit: true, canShare: true });
      const asKim = await svc.getView(kim, { id: shared.id });
      expect(asKim).toMatchObject({ canEdit: false, canShare: false });
      await expect(svc.updateView(kim, { id: shared.id, name: "Mine" })).rejects.toBeInstanceOf(Forbidden);
      await expect(svc.deleteView(kim, { id: shared.id })).rejects.toBeInstanceOf(Forbidden);
      await expect(svc.setViewVisibility(kim, { id: shared.id, visibility: "private" })).rejects.toBeInstanceOf(Forbidden);
      await expect(svc.reorderViews(kim, { ids: [shared.id], scope: "team" })).rejects.toBeInstanceOf(Forbidden);
    });

    it("writes shared-view changes, and only those, to the admin log", async () => {
      const shared = await svc.createView(ada, { name: "Audit me", conditions: { all: [OPEN] }, shared: true });
      await svc.updateView(ada, { id: shared.id, name: "Audited" });
      await svc.deleteView(ada, { id: shared.id });
      const events = await db.select().from(adminEvents).where(and(eq(adminEvents.entity, "view"), eq(adminEvents.entityId, shared.id))).orderBy(adminEvents.createdAt);
      expect(events.map((e) => e.type)).toEqual(["view_created", "view_updated", "view_deleted"]);
      expect(events[1]).toMatchObject({ actorType: "user", actorId: ada.id, oldValue: expect.objectContaining({ name: "Audit me" }), newValue: expect.objectContaining({ name: "Audited" }) });
      // Private changes stay out of it.
      const before = (await db.select().from(adminEvents).where(eq(adminEvents.entity, "view"))).length;
      const mine = await svc.createView(leo, { name: "Leo's", conditions: { all: [OPEN] } });
      await svc.updateView(leo, { id: mine.id, name: "Leo's own" });
      await svc.deleteView(leo, { id: mine.id });
      expect((await db.select().from(adminEvents).where(eq(adminEvents.entity, "view"))).length).toBe(before);
    });

    it("saves a private copy of a shared view ('Save as my view')", async () => {
      const shared = await svc.createView(ada, { name: "Team open", conditions: { all: [OPEN] }, shared: true });
      const copy = await svc.copyView(kim, { id: shared.id });
      expect(copy).toMatchObject({ name: "Team open (copy)", visibility: "private", createdBy: { id: kim.id }, canEdit: true, conditions: { all: [OPEN] } });
      await svc.updateView(kim, { id: copy.id, name: "Kim's open" });
      expect((await svc.getView(ada, { id: shared.id })).name).toBe("Team open");
      await expect(svc.getView(leo, { id: copy.id })).rejects.toBeInstanceOf(NotFound);
    });

    it("shares and unshares, but never hides an ownerless view", async () => {
      const mine = await svc.createView(ada, { name: "Ada's", conditions: { all: [OPEN] } });
      expect((await svc.listViews(kim)).map((v) => v.id)).not.toContain(mine.id);
      await svc.setViewVisibility(ada, { id: mine.id, visibility: "shared" });
      expect((await svc.listViews(kim)).map((v) => v.id)).toContain(mine.id);
      await svc.setViewPrefs(kim, { viewId: mine.id, hidden: true });
      await svc.setViewVisibility(ada, { id: mine.id, visibility: "private" });
      expect((await svc.listViews(kim)).map((v) => v.id)).not.toContain(mine.id);
      // Kim's settings for a view Kim can no longer see are gone.
      expect(await db.select().from(ticketViewPrefs).where(eq(ticketViewPrefs.viewId, mine.id))).toEqual([]);

      const [builtIn] = await db.insert(ticketViews).values({ name: "Built in", visibility: "shared", conditions: { all: [OPEN] } }).returning();
      await expect(svc.setViewVisibility(ada, { id: builtIn.id, visibility: "private" })).rejects.toBeInstanceOf(Conflict);
      expect((await svc.getView(kim, { id: builtIn.id })).createdBy).toBeNull();
    });

    it("keeps the AI, workflows and the system's missing person out of saving views", async () => {
      await expect(svc.createView(aiActor(), { name: "x", conditions: { all: [] } })).rejects.toBeInstanceOf(Forbidden);
      await expect(svc.createView(systemActor(), { name: "x", conditions: { all: [] } })).rejects.toBeInstanceOf(Forbidden);
      await expect(svc.listViews(userActor({ id: requesterId, role: "requester" }))).rejects.toBeInstanceOf(Forbidden);
    });

    it("refuses conditions that don't fit the fields", async () => {
      await expect(svc.createView(kim, { name: "Bad", conditions: { all: [{ field: "priority", op: "eq", value: "whenever" }] } })).rejects.toBeInstanceOf(ValidationFailed);
      await expect(svc.createView(kim, { name: "Bad", conditions: { all: [{ field: "subject", op: "eq", value: { $me: true } }] } })).rejects.toBeInstanceOf(ValidationFailed);
      await expect(svc.createView(kim, { name: "  ", conditions: { all: [] } })).rejects.toBeInstanceOf(ValidationFailed);
    });
  });

  describe("listing tickets", () => {
    it("reads $me as whoever is looking", async () => {
      const view = await svc.createView(ada, { name: "My open tickets", conditions: { all: [OPEN, MINE] }, shared: true });
      expect(await listed(kim, { viewId: view.id })).toEqual(["Kim open"]);
      expect(await listed(leo, { viewId: view.id })).toEqual(["Leo breaching", "Leo pending"]);
      expect(await listed(ada, { viewId: view.id })).toEqual([]);
    });

    it("lists unassigned and breaching-soon tickets like the inbox filters", async () => {
      expect(await listed(kim, { conditions: { all: [OPEN, { field: "assignee", op: "is_empty" }] } })).toEqual(["Unassigned new"]);
      expect(await listed(kim, { conditions: { all: [{ field: "sla_status", op: "eq", value: "breaching_soon" }] } })).toEqual(["Leo breaching"]);
    });

    it("puts the $daysAgo boundary at exactly N days before now", async () => {
      const [ticket] = await db.select().from(tickets).where(eq(tickets.subject, "Unassigned new"));
      const older = { conditions: { all: [{ field: "created_at", op: "lt", value: { $daysAgo: 50 } }] } } as const;
      const exactly = new Date(ticket.createdAt.getTime() + 50 * DAY);
      expect(await listed(kim, older, new Date(exactly.getTime() + 1))).toContain("Unassigned new");
      expect(await listed(kim, older, exactly)).not.toContain("Unassigned new");
      expect(await listed(kim, older, new Date(exactly.getTime() - 1))).not.toContain("Unassigned new");
    });

    it("treats an archived field as empty, and says so", async () => {
      const view = await svc.createView(kim, { name: "Laptops", conditions: { all: [{ field: "custom.device_type", op: "eq", value: "laptop" }] } });
      const empty = await svc.createView(kim, { name: "No device", conditions: { all: [OPEN, { field: "custom.device_type", op: "is_empty" }] } });
      expect(await listed(kim, { viewId: view.id })).toEqual(["Kim open"]);
      await db.update(fieldDefinitions).set({ archivedAt: new Date() }).where(eq(fieldDefinitions.key, "device_type"));

      expect(await listed(kim, { viewId: view.id })).toEqual([]);
      expect(await listed(kim, { viewId: empty.id })).toEqual(["Kim open", "Leo breaching", "Leo pending", "Unassigned new"]);
      const filter = await svc.ticketFilterForView(kim, { viewId: view.id });
      expect(filter.archivedFields).toEqual([{ field: "custom.device_type", label: "Device type" }]);
      expect((await svc.getView(kim, { id: view.id })).archivedFields).toEqual([{ field: "custom.device_type", label: "Device type" }]);

      // The old view can still be renamed and edited; a new view can't start using the archived field.
      await svc.updateView(kim, { id: view.id, name: "Old laptops", conditions: { all: [{ field: "custom.device_type", op: "eq", value: "phone" }] } });
      await expect(svc.createView(kim, { name: "New", conditions: { all: [{ field: "custom.device_type", op: "eq", value: "laptop" }] } })).rejects.toBeInstanceOf(
        ValidationFailed,
      );
      await db.update(fieldDefinitions).set({ archivedAt: null }).where(eq(fieldDefinitions.key, "device_type"));
    });
  });

  describe("personal order, hidden and default views", () => {
    it("orders, hides and picks one default per person", async () => {
      const a = await svc.createView(leo, { name: "A", conditions: { all: [] } });
      const b = await svc.createView(leo, { name: "B", conditions: { all: [] } });
      const c = await svc.createView(leo, { name: "C", conditions: { all: [] } });
      const names = async () => (await svc.listViews(leo)).filter((v) => ["A", "B", "C"].includes(v.name)).map((v) => v.name);
      expect(await names()).toEqual(["A", "B", "C"]);
      await svc.reorderViews(leo, { ids: [c.id, a.id], scope: "mine" });
      const list = await svc.listViews(leo);
      expect(list.slice(0, 2).map((v) => v.name)).toEqual(["C", "A"]); // placed views come first
      expect(await names()).toEqual(["C", "A", "B"]);

      await svc.setViewPrefs(leo, { viewId: b.id, hidden: true });
      await svc.setViewPrefs(leo, { viewId: a.id, isDefault: true });
      await svc.setViewPrefs(leo, { viewId: c.id, isDefault: true });
      const after = await svc.listViews(leo);
      expect(after.filter((v) => v.isDefault).map((v) => v.name)).toEqual(["C"]);
      expect(after.find((v) => v.id === b.id)?.hidden).toBe(true);
      // Hidden views aren't counted.
      expect((await svc.countViews(leo)).map((x) => x.viewId)).not.toContain(b.id);
      // Kim's settings are Kim's own.
      expect((await svc.listViews(kim)).some((v) => v.isDefault)).toBe(false);
      await expect(svc.setViewPrefs(kim, { viewId: a.id, hidden: true })).rejects.toBeInstanceOf(NotFound);
    });

    it("sets the team order of shared views", async () => {
      const shared = (await svc.listViews(ada)).filter((v) => v.visibility === "shared");
      const reversed = [...shared].reverse().map((v) => v.id);
      await svc.reorderViews(ada, { ids: reversed, scope: "team" });
      const asLeo = (await svc.listViews(userActor({ id: (await db.insert(users).values({ email: "new@acme-robotics.example", name: "New Agent", role: "agent" }).returning())[0].id, role: "agent" }))).map((v) => v.id);
      expect(asLeo).toEqual(reversed);
      await expect(svc.reorderViews(ada, { ids: [reversed[0], reversed[0]], scope: "team" })).rejects.toBeInstanceOf(ValidationFailed);
    });
  });

  describe("counts", () => {
    it("counts each visible view in one go, matching what the view lists", async () => {
      const counts = await svc.countViews(kim);
      const views = (await svc.listViews(kim)).filter((v) => !v.hidden);
      expect(counts.map((c) => c.viewId)).toEqual(views.slice(0, svc.MAX_COUNTED_VIEWS).map((v) => v.id));
      for (const { viewId, count } of counts) expect(count).toBe((await listed(kim, { viewId })).length);
    });

    it("counts and lists only tickets the person may see", async () => {
      const [hr] = await db.insert(teams).values({ name: "HR" }).returning();
      await db.insert(tickets).values({ subject: "HR secret", status: "open", requesterId, teamId: hr.id });
      const view = await svc.createView(kim, { name: "Everything open", conditions: { all: [OPEN] } });
      const count = async (actor: Actor) => (await svc.countViews(actor)).find((c) => c.viewId === view.id)?.count;
      expect(await listed(kim, { viewId: view.id })).not.toContain("HR secret");
      expect(await listed(ada, { conditions: { all: [OPEN] } })).toContain("HR secret");
      expect(await count(kim)).toBe((await listed(kim, { viewId: view.id })).length);
      // "My departments" for Kim is the default department, not HR.
      expect(await listed(kim, { conditions: { all: [{ field: "team", op: "in", value: [{ $myTeams: true }] }] } })).not.toContain("HR secret");
      await db.delete(tickets).where(eq(tickets.subject, "HR secret"));
      await svc.deleteView(kim, { id: view.id });
    });

    it("leaves runbook task tickets out of lists and counts unless the view asks about them", async () => {
      const [parent] = await db.insert(tickets).values({ subject: "RB onboarding", status: "open", requesterId, teamId: DESK }).returning();
      const [rb] = await db.insert(runbooks).values({ ticketId: parent.id, kind: "onboarding", state: "active", subject: { name: "Ari New" }, anchorDate: "2026-12-14" }).returning();
      await db.update(tickets).set({ runbookId: rb.id }).where(eq(tickets.id, parent.id));
      await db.insert(tickets).values({ subject: "RB task laptop", status: "open", requesterId, teamId: DESK, runbookId: rb.id, taskKey: "laptop" });
      const plain = await svc.createView(kim, { name: "Open, plain", conditions: { all: [OPEN] } });
      const tasks = await svc.createView(kim, { name: "Open tasks", conditions: { all: [OPEN, { field: "is_runbook_task", op: "eq", value: true }] } });
      const count = async (id: string) => (await svc.countViews(kim)).find((c) => c.viewId === id)?.count;
      // The runbook ticket itself is a normal ticket; its task isn't listed by default.
      expect(await listed(kim, { viewId: plain.id })).toContain("RB onboarding");
      expect(await listed(kim, { viewId: plain.id })).not.toContain("RB task laptop");
      expect(await listed(kim, { conditions: { all: [{ field: "runbook_kind", op: "eq", value: "onboarding" }] } })).toEqual(["RB onboarding"]);
      expect(await listed(kim, { viewId: tasks.id })).toEqual(["RB task laptop"]);
      expect(await count(plain.id)).toBe((await listed(kim, { viewId: plain.id })).length);
      expect(await count(tasks.id)).toBe(1);
      await svc.deleteView(kim, { id: plain.id });
      await svc.deleteView(kim, { id: tasks.id });
      await db.delete(tickets).where(eq(tickets.runbookId, rb.id));
    });

    it("stops at 25 views", async () => {
      for (let i = 0; i < 26; i++) await svc.createView(kim, { name: `Bulk ${i}`, conditions: { all: [OPEN] } });
      expect(await svc.countViews(kim)).toHaveLength(25);
    });
  });

  describe.runIf(process.env.VIEWS_TIMING === "1")("timing", () => {
    it("counts 25 views over 10,000 tickets", async () => {
      await db.execute(sql`
        insert into ${tickets} (subject, status, priority, requester_id, assignee_id, created_at, custom, first_response_due_at, first_response_warn_at, team_id)
        select 'Synthetic ' || g,
          (array['new','open','pending','resolved','closed'])[1 + g % 5],
          (array['low','normal','high','urgent'])[1 + g % 4],
          ${requesterId}::uuid,
          case when g % 3 = 0 then null when g % 3 = 1 then ${kim.id}::uuid else ${leo.id}::uuid end,
          now() - (g % 90) * interval '1 day',
          jsonb_build_object('device_type', (array['laptop','phone', ''])[1 + g % 3]),
          now() + (g % 7 - 3) * interval '1 hour',
          now() + (g % 7 - 5) * interval '1 hour',
          ${DESK}::uuid
        from generate_series(1, 10000) g`);
      await db.execute(sql`analyze ${tickets}`);
      // A fresh agent with 25 views of every kind: custom fields, SLA, "days ago", text search, nested groups.
      const [u] = await db.insert(users).values({ email: "timing@acme-robotics.example", name: "Timing Agent", role: "agent" }).returning();
      const agent = userActor({ id: u.id, role: "agent" });
      await db.insert(teamMembers).values({ teamId: DESK, userId: u.id });
      const kinds = [
        { all: [OPEN, MINE] },
        { all: [OPEN, { field: "assignee", op: "is_empty" }] },
        { all: [{ field: "sla_status", op: "eq", value: "breaching_soon" }] },
        { all: [{ field: "sla_status", op: "in", value: ["breached", "on_track"] }] },
        { all: [OPEN, { field: "created_at", op: "lt", value: { $daysAgo: 30 } }, { field: "priority", op: "gt", value: "normal" }] },
        { all: [{ field: "custom.device_type", op: "in", value: ["laptop", "phone"] }] },
        { any: [{ field: "custom.device_type", op: "is_empty" }, { field: "subject", op: "contains", value: "99" }] },
        { all: [{ field: "requester_email", op: "contains", value: "example" }, { any: [{ field: "tags", op: "contains", value: "vpn" }, { field: "updated_at", op: "gt", value: { $daysAgo: 7 } }] }] },
      ];
      for (let i = 0; i < 25; i++) await svc.createView(agent, { name: `Timing ${i}`, conditions: kinds[i % kinds.length] as never });
      const times: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        expect(await svc.countViews(agent)).toHaveLength(25);
        times.push(Math.round(performance.now() - t0));
      }
      const [jit] = (await db.execute(sql`show jit`)) as unknown as { jit: string }[];
      console.log(`countViews over ${await db.$count(tickets)} tickets, 25 mixed views (jit=${jit.jit}): ${times.join(", ")} ms`);
    });
  });
});
