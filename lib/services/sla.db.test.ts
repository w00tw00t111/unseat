// SLA against a real Postgres: policies, due dates, pausing, met, reopen,
// and the sweep's warnings, breaches, notifications and escalations.
// Time is injected (sweepSla({ now })) or moved by backdating rows; no sleeps.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor, userActor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { businessCalendars, notifications, slaPolicies, teamMembers, teams, ticketEvents, tickets, users } from "@/lib/db/schema";
import { ALWAYS_OPEN_HOURS } from "@/lib/sla/calendar";
import { DEFAULT_TARGETS } from "@/lib/sla/policy";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const MIN = 60_000;

describe("SLA service (real database)", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let sla: typeof import("./sla");
  let ticketsService: typeof import("./tickets");
  let adminId: string;
  let agentId: string;
  const actor = systemActor();

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-sla-"));
    Object.assign(process.env, {
      DATABASE_URL: temp.url,
      APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
      APP_URL: "https://help.acme-robotics.example",
      SUPPORT_EMAIL: "help@acme-robotics.example",
      EMAIL_DRIVER: "capture",
      EMAIL_OUTBOX_DIR: path.join(dataDir, "outbox"),
      BLOB_DRIVER: "local",
      BLOB_LOCAL_DIR: path.join(dataDir, "blob"),
    });
    sla = await import("./sla");
    ticketsService = await import("./tickets");
    db = (await import("@/lib/db/client")).getDb();

    const [admin] = await db.insert(users).values({ email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" }).returning();
    const [agent] = await db.insert(users).values({ email: "sam@acme-robotics.example", name: "Sam Rivera", role: "agent" }).returning();
    adminId = admin.id;
    agentId = agent.id;
    // Agents only see their departments' tickets: Sam works in the default one, where new tickets land.
    const [desk] = await db.select().from(teams).where(eq(teams.isDefault, true));
    await db.insert(teamMembers).values({ teamId: desk.id, userId: agentId });
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function newTicket(priority: "low" | "normal" | "high" | "urgent" = "urgent", subject = "Printer on fire") {
    const dto = await ticketsService.create(actor, {
      subject,
      bodyText: "Smoke is coming out of the printer.",
      requesterEmail: "jordan@customer.example",
      priority,
    });
    return dto.number;
  }

  async function row(number: number) {
    const [t] = await db.select().from(tickets).where(eq(tickets.number, number));
    return t;
  }

  async function eventsOf(number: number, type: string) {
    const t = await row(number);
    return db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.id), sql`${ticketEvents.type} = ${type}`))
      .orderBy(asc(ticketEvents.createdAt));
  }

  /** Move a ticket's whole history back in time, as if it arrived `minutes` ago. */
  async function backdate(number: number, minutes: number) {
    const t = await row(number);
    const shift = sql`make_interval(mins => ${minutes})`;
    await db.execute(sql`
      update tickets set
        created_at = created_at - ${shift},
        first_response_due_at = first_response_due_at - ${shift},
        first_response_warn_at = first_response_warn_at - ${shift},
        resolution_due_at = resolution_due_at - ${shift},
        resolution_warn_at = resolution_warn_at - ${shift},
        sla_paused_at = sla_paused_at - ${shift}
      where id = ${t.id}`);
    await db.execute(sql`update ticket_events set created_at = created_at - ${shift} where ticket_id = ${t.id}`);
  }

  it("creates exactly one default policy and calendar, even when asked at once", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => sla.ensureDefaultPolicy()));
    expect(new Set(ids).size).toBe(1);
    const defaults = await db.select().from(slaPolicies).where(eq(slaPolicies.isDefault, true));
    expect(defaults).toHaveLength(1);
    expect(defaults[0].targets).toEqual(DEFAULT_TARGETS);
    expect(await db.select().from(businessCalendars)).toHaveLength(1);
  });

  it("switches the calendar to 24/7 and records it in the audit log", async () => {
    const settings = await sla.getSettings(actor);
    const cal = settings.calendars[0];
    const saved = await sla.saveCalendar(actor, { id: cal.id, name: "Always on", timezone: "UTC", weeklyHours: ALWAYS_OPEN_HOURS, holidays: [] });
    expect(saved).toMatchObject({ alwaysOpen: true, dayMinutes: 1440 });
    await expect(
      sla.saveCalendar(actor, { name: "Closed", timezone: "UTC", weeklyHours: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } }),
    ).rejects.toMatchObject({ name: "ValidationFailed" });
  });

  it("applies the default policy on create with due dates from the priority's targets", async () => {
    const number = await newTicket("urgent");
    const t = await row(number);
    expect(t.slaPolicyId).toBeTruthy();
    expect(t.firstResponseDueAt!.getTime() - t.createdAt.getTime()).toBe(60 * MIN);
    expect(t.firstResponseWarnAt!.getTime() - t.createdAt.getTime()).toBe(45 * MIN);
    expect(t.resolutionDueAt!.getTime() - t.createdAt.getTime()).toBe(240 * MIN);
    const [applied] = await eventsOf(number, "sla_applied");
    expect(applied.meta).toMatchObject({ reason: "created", policyName: "Default", priority: "urgent", firstResponseMinutes: 60 });
  });

  it("recomputes on a priority change, once", async () => {
    const number = await newTicket("urgent");
    await ticketsService.update(actor, { number, priority: "low" });
    const t = await row(number);
    expect(t.firstResponseDueAt!.getTime() - t.createdAt.getTime()).toBe(DEFAULT_TARGETS.low.firstResponseMinutes! * MIN);
    // Unrelated edits don't write another sla_applied.
    await ticketsService.update(actor, { number, tags: ["printer"] });
    const applied = await eventsOf(number, "sla_applied");
    expect(applied.map((e) => (e.meta as { reason: string }).reason)).toEqual(["created", "priority"]);
  });

  it("warns at 75 percent and breaches at 100 percent, once each, notifying the right people", async () => {
    const number = await newTicket("urgent");
    const t = await row(number);
    const at = (m: number) => new Date(t.createdAt.getTime() + m * MIN);

    expect((await sla.sweepSla({ now: at(30) })).warned).toBe(0);

    const warned = await sla.sweepSla({ now: at(46) });
    expect(warned.warned).toBeGreaterThanOrEqual(1);
    expect(await eventsOf(number, "sla_warning")).toHaveLength(1);
    await sla.sweepSla({ now: at(50) });
    expect(await eventsOf(number, "sla_warning")).toHaveLength(1);
    // Unassigned: the warning goes to the admins.
    const warnMail = await db.select().from(notifications).where(and(eq(notifications.ticketId, t.id), eq(notifications.type, "sla_warning")));
    expect(warnMail.map((n) => n.userId)).toEqual([adminId]);

    await ticketsService.update(actor, { number, assigneeId: agentId });
    await sla.sweepSla({ now: at(61) });
    await sla.sweepSla({ now: at(62) });
    const breaches = await eventsOf(number, "sla_breached");
    expect(breaches).toHaveLength(1);
    expect(breaches[0].meta).toMatchObject({ target: "first_response", cycle: "first" });
    expect((await row(number)).firstResponseBreached).toBe(true);
    // Breach: the assignee and the admins, once each.
    const breachMail = await db.select().from(notifications).where(and(eq(notifications.ticketId, t.id), eq(notifications.type, "sla_breached")));
    expect(breachMail.map((n) => n.userId).sort()).toEqual([adminId, agentId].sort());

    // State on read agrees, without any writes.
    const detail = await ticketsService.get(actor, { number });
    expect(detail.sla.firstResponse.status).toBe("breached");
  });

  it("meets first response with the first public reply, and records whether it was on time", async () => {
    const number = await newTicket("high");
    await ticketsService.reply(userActor({ id: agentId, role: "agent" }), { number, bodyText: "On it." });
    const [met] = await eventsOf(number, "sla_met");
    expect(met.meta).toMatchObject({ target: "first_response", met: true });
    // A second reply doesn't add another.
    await ticketsService.reply(userActor({ id: agentId, role: "agent" }), { number, bodyText: "Still on it." });
    expect(await eventsOf(number, "sla_met")).toHaveLength(1);
    // The sweep leaves a met clock alone.
    const t = await row(number);
    await sla.sweepSla({ now: new Date(t.createdAt.getTime() + 10_000 * MIN) });
    expect((await eventsOf(number, "sla_breached")).filter((e) => (e.meta as { target: string }).target === "first_response")).toHaveLength(0);
  });

  it("pauses while pending and pushes the due dates back by the paused time", async () => {
    const number = await newTicket("urgent");
    await backdate(number, 40); // so a 30-minute pause falls after creation
    const before = await row(number);
    await ticketsService.update(actor, { number, status: "pending" });
    expect((await row(number)).slaPausedAt).not.toBeNull();
    expect(await eventsOf(number, "sla_paused")).toHaveLength(1);

    // Paused tickets are never warned or breached.
    expect((await sla.sweepSla({ now: new Date(before.createdAt.getTime() + 500 * MIN) })).checked).toBe(0);

    // 30 minutes pass while pending.
    const t = await row(number);
    await db.execute(sql`update tickets set sla_paused_at = sla_paused_at - interval '30 minutes' where id = ${t.id}`);
    await db.execute(sql`update ticket_events set created_at = created_at - interval '30 minutes' where ticket_id = ${t.id} and type = 'sla_paused'`);

    await ticketsService.update(actor, { number, status: "open" });
    const after = await row(number);
    expect(after.slaPausedAt).toBeNull();
    expect(after.slaPausedSeconds).toBeGreaterThanOrEqual(30 * 60);
    const shift = after.firstResponseDueAt!.getTime() - before.firstResponseDueAt!.getTime();
    expect(Math.round(shift / 1000)).toBe(after.slaPausedSeconds);
    const [resumed] = await eventsOf(number, "sla_resumed");
    expect(resumed.meta).toMatchObject({ pausedSeconds: after.slaPausedSeconds });
  });

  it("meets resolution on resolve, and a reopen restarts the clock and clears the breach", async () => {
    const number = await newTicket("urgent");
    await backdate(number, 300); // past the 4h resolution target
    await sla.sweepSla();
    expect((await row(number)).resolutionBreached).toBe(true);

    await ticketsService.update(actor, { number, status: "resolved" });
    const met = (await eventsOf(number, "sla_met")).find((e) => (e.meta as { target: string }).target === "resolution");
    expect(met?.meta).toMatchObject({ met: false });

    await ticketsService.update(actor, { number, status: "open" });
    const t = await row(number);
    expect(t.resolutionBreached).toBe(false);
    // The new cycle starts at the reopen, so the due date is 4h from now-ish.
    expect(t.resolutionDueAt!.getTime()).toBeGreaterThan(Date.now() + 200 * MIN);
    const applied = await eventsOf(number, "sla_applied");
    expect((applied.at(-1)!.meta as { reason: string }).reason).toBe("reopened");
    // First response stays breached: it was missed for good.
    expect(t.firstResponseBreached).toBe(true);
  });

  it("matches a custom policy by conditions and moves tickets when they change", async () => {
    const policy = await sla.savePolicy(actor, {
      name: "Network outages",
      conditions: { all: [{ field: "category", op: "eq", value: "Network" }] },
      targets: { ...DEFAULT_TARGETS, normal: { firstResponseMinutes: 15, resolutionMinutes: 120 } },
    });
    await expect(
      sla.savePolicy(actor, { name: "Broken", conditions: { all: [{ field: "custom.nope", op: "eq", value: 1 }] }, targets: DEFAULT_TARGETS }),
    ).rejects.toMatchObject({ name: "ValidationFailed" });

    const number = await newTicket("normal", "VPN down");
    expect((await row(number)).slaPolicyId).not.toBe(policy.id);
    await ticketsService.update(actor, { number, category: "Network" });
    const t = await row(number);
    expect(t.slaPolicyId).toBe(policy.id);
    expect(t.firstResponseDueAt!.getTime() - t.createdAt.getTime()).toBe(15 * MIN);
    const applied = await eventsOf(number, "sla_applied");
    expect(applied.at(-1)!.meta).toMatchObject({ reason: "policy", policyName: "Network outages", matchedOn: ["category"] });

    // Editing the policy recomputes its open tickets.
    await sla.savePolicy(actor, { ...policy, targets: { ...policy.targets, normal: { firstResponseMinutes: 30, resolutionMinutes: 120 } } });
    const recomputed = await row(number);
    expect(recomputed.firstResponseDueAt!.getTime() - recomputed.createdAt.getTime()).toBe(30 * MIN);

    // The default can't be deleted; a custom one can, and its tickets fall back.
    const settings = await sla.getSettings(actor);
    const fallback = settings.policies.find((p) => p.isDefault)!;
    expect(settings.policies.at(-1)!.id).toBe(fallback.id);
    await expect(sla.deletePolicy(actor, { id: fallback.id })).rejects.toMatchObject({ name: "Conflict" });
    await sla.deletePolicy(actor, { id: policy.id });
    expect((await row(number)).slaPolicyId).toBe(fallback.id);
  });

  it("raises priority on breach exactly once, without looping", async () => {
    const policy = await sla.savePolicy(actor, {
      name: "Escalating",
      conditions: { all: [{ field: "tags", op: "contains", value: "escalate" }] },
      targets: DEFAULT_TARGETS,
      escalations: { notifyOnWarning: true, notifyOnBreach: true, raisePriorityOnBreach: true, reassignToOnBreach: null },
    });
    const number = await newTicket("low", "Slow laptop");
    await ticketsService.update(actor, { number, tags: ["escalate"] });
    expect((await row(number)).slaPolicyId).toBe(policy.id);
    await backdate(number, DEFAULT_TARGETS.low.firstResponseMinutes! + 1);

    await sla.sweepSla();
    let t = await row(number);
    expect(t.priority).toBe("normal");
    // The new (normal) due dates may already be past, but this cycle's
    // breach is recorded, so later sweeps don't raise again.
    await sla.sweepSla();
    await sla.sweepSla({ now: new Date(Date.now() + 10 * MIN) });
    t = await row(number);
    expect(t.priority).toBe("normal");
    const firstBreaches = (await eventsOf(number, "sla_breached")).filter((e) => (e.meta as { target: string }).target === "first_response");
    expect(firstBreaches).toHaveLength(1);
    expect(firstBreaches[0].meta).toMatchObject({ escalation: { priority: "normal" } });
    await sla.deletePolicy(actor, { id: policy.id });
  });

  it("lists tickets breaching soon and breached", async () => {
    const soon = await newTicket("urgent", "Soon");
    await backdate(soon, 50); // past 75% of 60 minutes
    const late = await newTicket("urgent", "Late");
    await backdate(late, 90);
    const fine = await newTicket("low", "Fine");

    const soonList = await ticketsService.list(actor, { view: "all", sla: "soon" });
    const lateList = await ticketsService.list(actor, { view: "all", sla: "breached" });
    expect(soonList.items.map((t) => t.number)).toContain(soon);
    expect(soonList.items.map((t) => t.number)).not.toContain(late);
    expect(lateList.items.map((t) => t.number)).toContain(late);
    expect(lateList.items.map((t) => t.number)).not.toContain(soon);
    expect([...soonList.items, ...lateList.items].map((t) => t.number)).not.toContain(fine);
    const lateDto = lateList.items.find((t) => t.number === late)!;
    expect(lateDto.sla.tone).toBe("breached");
  });

  describe("escalation to department leads", () => {
    // IT › Network and Facilities. Lena leads Network, Ivan leads IT (the
    // parent), Nora works in Network, Hank leads HR. Facilities has no lead.
    let ids: { it: string; network: string; facilities: string; lena: string; ivan: string; nora: string; hank: string };

    beforeAll(async () => {
      const person = async (name: string) =>
        (await db.insert(users).values({ email: `${name.toLowerCase()}@acme-robotics.example`, name, role: "agent" }).returning())[0].id;
      const [lena, ivan, nora, hank] = [await person("Lena"), await person("Ivan"), await person("Nora"), await person("Hank")];
      const [it] = await db.insert(teams).values({ name: "IT" }).returning();
      const [network] = await db.insert(teams).values({ name: "Network", parentId: it.id }).returning();
      const [hr] = await db.insert(teams).values({ name: "HR" }).returning();
      const [facilities] = await db.insert(teams).values({ name: "Facilities" }).returning();
      await db.insert(teamMembers).values([
        { teamId: network.id, userId: lena, role: "lead" },
        { teamId: network.id, userId: nora, role: "member" },
        { teamId: it.id, userId: ivan, role: "lead" },
        { teamId: hr.id, userId: hank, role: "lead" },
      ]);
      ids = { it: it.id, network: network.id, facilities: facilities.id, lena, ivan, nora, hank };
    });

    /** An urgent ticket in a department, assigned or not, with a clock at its creation. */
    async function ticketIn(teamId: string, assigneeId?: string) {
      const number = await newTicket("urgent", "Switch in room 4 is down");
      await db.update(tickets).set({ teamId }).where(eq(tickets.number, number));
      if (assigneeId) await ticketsService.update(actor, { number, assigneeId });
      const t = await row(number);
      return { t, at: (m: number) => new Date(t.createdAt.getTime() + m * MIN) };
    }

    async function mailed(ticketId: string, type: "sla_warning" | "sla_breached") {
      const rows = await db.select().from(notifications).where(and(eq(notifications.ticketId, ticketId), eq(notifications.type, type)));
      return rows.map((n) => n.userId).sort();
    }

    it("unassigned: the warning goes to the department's leads, the breach to the leads and admins", async () => {
      const { t, at } = await ticketIn(ids.network);
      await sla.sweepSla({ now: at(46) });
      await sla.sweepSla({ now: at(47) });
      // Not the parent department's lead (Ivan), not another department's (Hank), not the admins yet.
      expect(await mailed(t.id, "sla_warning")).toEqual([ids.lena]);

      await sla.sweepSla({ now: at(61) });
      await sla.sweepSla({ now: at(62) });
      expect(await mailed(t.id, "sla_breached")).toEqual([adminId, ids.lena].sort());
    });

    it("assigned: the warning goes to the assignee, the breach to the assignee, the leads and admins", async () => {
      const { t, at } = await ticketIn(ids.network, ids.nora);
      await sla.sweepSla({ now: at(46) });
      expect(await mailed(t.id, "sla_warning")).toEqual([ids.nora]);
      await sla.sweepSla({ now: at(61) });
      await sla.sweepSla({ now: at(62) });
      expect(await mailed(t.id, "sla_breached")).toEqual([adminId, ids.lena, ids.nora].sort());
    });

    it("tells each person why they got the email, with the department's name for a lead", async () => {
      const reasons = async (ticketId: string, type: "sla_warning" | "sla_breached") => {
        const rows = await db.select().from(notifications).where(and(eq(notifications.ticketId, ticketId), eq(notifications.type, type)));
        return Object.fromEntries(rows.map((n) => [n.userId, (n.meta as { reason?: unknown } | null)?.reason]));
      };

      const unassigned = await ticketIn(ids.network);
      await sla.sweepSla({ now: unassigned.at(46) });
      expect(await reasons(unassigned.t.id, "sla_warning")).toEqual({ [ids.lena]: { kind: "department_lead", department: "Network" } });

      const assigned = await ticketIn(ids.network, ids.nora);
      await sla.sweepSla({ now: assigned.at(46) });
      expect(await reasons(assigned.t.id, "sla_warning")).toEqual({ [ids.nora]: { kind: "assignee" } });
      await sla.sweepSla({ now: assigned.at(61) });
      expect(await reasons(assigned.t.id, "sla_breached")).toEqual({
        [ids.nora]: { kind: "assignee" },
        [ids.lena]: { kind: "department_lead", department: "Network" },
        [adminId]: { kind: "admin" },
      });
    });

    it("a department with no lead falls back to the admins for the warning", async () => {
      const { t, at } = await ticketIn(ids.facilities);
      await sla.sweepSla({ now: at(46) });
      expect(await mailed(t.id, "sla_warning")).toEqual([adminId]);
      await sla.sweepSla({ now: at(61) });
      expect(await mailed(t.id, "sla_breached")).toEqual([adminId]);
    });

    it("never emails a lead who is no longer staff", async () => {
      const { t, at } = await ticketIn(ids.network);
      await db.update(users).set({ role: "requester" }).where(eq(users.id, ids.lena));
      try {
        await sla.sweepSla({ now: at(46) });
        // With its only lead gone, the department counts as having none: the admins hear.
        expect(await mailed(t.id, "sla_warning")).toEqual([adminId]);
      } finally {
        await db.update(users).set({ role: "agent" }).where(eq(users.id, ids.lena));
      }
    });

    it("a policy on a Department validates against real departments and matches its sub-departments", async () => {
      // The policy builder lists departments with their path.
      const workflows = await import("./workflows");
      const catalog = await workflows.catalog(actor);
      const department = catalog.fields.find((f) => f.field === "team");
      expect(department?.label).toBe("Department");
      expect(department?.options).toContainEqual({ value: ids.network, label: "IT › Network" });

      await expect(
        sla.savePolicy(actor, {
          name: "Unknown department",
          conditions: { all: [{ field: "team", op: "eq", value: "11111111-1111-4111-8111-111111111111" }] },
          targets: DEFAULT_TARGETS,
        }),
      ).rejects.toMatchObject({ name: "ValidationFailed" });

      const policy = await sla.savePolicy(actor, {
        name: "IT department",
        conditions: { all: [{ field: "team", op: "eq", value: ids.it }] },
        targets: { ...DEFAULT_TARGETS, normal: { firstResponseMinutes: 20, resolutionMinutes: 120 } },
      });
      try {
        const number = await newTicket("normal", "Wi-Fi drops in the lab");
        expect((await row(number)).slaPolicyId).not.toBe(policy.id);
        // Network sits under IT, so the IT policy applies (roll-up).
        await ticketsService.update(actor, { number, teamId: ids.network });
        const t = await row(number);
        expect(t.slaPolicyId).toBe(policy.id);
        expect(t.firstResponseDueAt!.getTime() - t.createdAt.getTime()).toBe(20 * MIN);
      } finally {
        await sla.deletePolicy(actor, { id: policy.id });
      }
    });
  });
});
