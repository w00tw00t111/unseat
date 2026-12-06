// HR Runbook reports against a real Postgres: the headline numbers (started,
// completed, time to ready, Day-1 readiness, access removal, open by state),
// overdue tasks by department, and the same metrics through the report
// builder. An agent sees only their departments' runbooks, and a
// confidential runbook only when they're on it.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { runbooks, teamMembers, teams, tickets, users } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const ONBOARDING = "00000000-0000-4000-8000-00000000d001";
const OFFBOARDING = "00000000-0000-4000-8000-00000000d002";

describe("runbook reports", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let reports: typeof import("./reports");
  let runbookReports: typeof import("./reports-runbooks");
  let admin: Actor;
  let itAgent: Actor; // in IT
  let hrAgent: Actor; // in HR, and assignee of the confidential offboarding
  const ids = { it: "", hr: "" };
  // Whole hours, so the times below come out exact.
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const ago = (ms: number) => new Date(now - ms);
  const dayOf = (d: Date) => d.toISOString().slice(0, 10);
  const range = () => ({ from: ago(7 * DAY).toISOString(), to: new Date(Date.now() + 60_000).toISOString() });

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    reports = await import("./reports");
    runbookReports = await import("./reports-runbooks");
    db = (await import("@/lib/db/client")).getDb();

    const [a, i, h, r] = await db
      .insert(users)
      .values([
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "ivan@acme-robotics.example", name: "Ivan IT", role: "agent" },
        { email: "hana@acme-robotics.example", name: "Hana HR", role: "agent" },
        { email: "people@acme-robotics.example", name: "People Team", role: "requester" },
      ])
      .returning({ id: users.id });
    admin = userActor({ id: a.id, role: "admin" });
    itAgent = userActor({ id: i.id, role: "agent" });
    hrAgent = userActor({ id: h.id, role: "agent" });
    const [it, hr] = await db.insert(teams).values([{ name: "IT" }, { name: "HR" }]).returning({ id: teams.id });
    Object.assign(ids, { it: it.id, hr: hr.id });
    await db.insert(teamMembers).values([
      { teamId: it.id, userId: i.id },
      { teamId: hr.id, userId: h.id },
    ]);

    // The starter templates' versions and Day-1-blocking steps, as seeded by the migration.
    const version = async (id: string) =>
      Number(((await db.execute(sql`select version from runbook_templates where id = ${id}`)) as unknown as { version: number }[])[0].version);
    const onboardingVersion = await version(ONBOARDING);
    const offboardingVersion = await version(OFFBOARDING);
    const day1Keys = (
      (await db.execute(
        sql`select key from runbook_template_tasks where template_id = ${ONBOARDING} and version = ${onboardingVersion} and day1_blocking order by position`,
      )) as unknown as { key: string }[]
    ).map((row) => row.key);
    expect(day1Keys.length).toBeGreaterThan(1);

    /** A runbook ticket, its runbooks row, and its task tickets. */
    async function makeRunbook(opts: {
      kind: "onboarding" | "offboarding";
      state: "requested" | "active" | "complete";
      teamId: string;
      startedAt: Date | null;
      completedAt?: Date;
      anchor: Date;
      cutoffAt?: Date;
      confidential?: boolean;
      assigneeId?: string;
      tasks: { key: string; status: "open" | "resolved"; resolvedAt?: Date; dueAt?: Date }[];
    }) {
      const confidential = opts.confidential ?? false;
      const [ticket] = await db
        .insert(tickets)
        .values({
          subject: `${opts.kind} runbook`,
          status: opts.state === "complete" ? "resolved" : "open",
          requesterId: r.id,
          teamId: opts.teamId,
          assigneeId: opts.assigneeId ?? null,
          category: opts.kind === "onboarding" ? "Onboarding" : "Offboarding",
          createdVia: "runbook",
          confidential,
        })
        .returning({ id: tickets.id });
      const [runbook] = await db
        .insert(runbooks)
        .values({
          ticketId: ticket.id,
          templateId: opts.kind === "onboarding" ? ONBOARDING : OFFBOARDING,
          templateVersion: opts.kind === "onboarding" ? onboardingVersion : offboardingVersion,
          kind: opts.kind,
          state: opts.state,
          subject: { name: "Sam Example" },
          anchorDate: dayOf(opts.anchor),
          cutoffAt: opts.cutoffAt ?? null,
          timezone: "UTC",
          startedAt: opts.startedAt,
          completedAt: opts.completedAt ?? null,
        })
        .returning({ id: runbooks.id });
      await db.update(tickets).set({ runbookId: runbook.id }).where(sql`${tickets.id} = ${ticket.id}`);
      if (opts.tasks.length) {
        await db.insert(tickets).values(
          opts.tasks.map((task) => ({
            subject: task.key,
            status: task.status,
            requesterId: r.id,
            teamId: opts.teamId,
            runbookId: runbook.id,
            taskKey: task.key,
            dueAt: task.dueAt ?? null,
            resolvedAt: task.resolvedAt ?? null,
            createdVia: "runbook" as const,
            confidential,
          })),
        );
      }
    }

    // A: IT onboarding, every Day-1 step done two days after starting, before the start date. Plus one overdue extra step.
    await makeRunbook({
      kind: "onboarding",
      state: "active",
      teamId: it.id,
      startedAt: ago(5 * DAY),
      anchor: ago(DAY),
      tasks: [...day1Keys.map((key) => ({ key, status: "resolved" as const, resolvedAt: ago(3 * DAY) })), { key: "extra_step", status: "open", dueAt: ago(2 * HOUR) }],
    });
    // B: HR onboarding whose start date passed with a Day-1 step still open (and overdue).
    await makeRunbook({
      kind: "onboarding",
      state: "active",
      teamId: hr.id,
      startedAt: ago(4 * DAY),
      anchor: ago(DAY),
      tasks: day1Keys.map((key, n) =>
        n === 0 ? { key, status: "open" as const, dueAt: ago(2 * DAY) } : { key, status: "resolved" as const, resolvedAt: ago(3 * DAY) },
      ),
    });
    // C: confidential IT offboarding, sign-in blocked two hours after the cut-off; assigned to the HR agent.
    await makeRunbook({
      kind: "offboarding",
      state: "complete",
      teamId: it.id,
      confidential: true,
      assigneeId: h.id,
      startedAt: ago(6 * DAY),
      completedAt: ago(2 * DAY),
      anchor: ago(3 * DAY),
      cutoffAt: ago(3 * DAY),
      tasks: [
        { key: "block_signin", status: "resolved", resolvedAt: ago(3 * DAY - 2 * HOUR) },
        // An overdue step, but the runbook is confidential: no IT agent sees it.
        { key: "collect_devices", status: "open", dueAt: ago(HOUR) },
      ],
    });
    // D: a requested IT onboarding from the intake form, not started yet.
    await makeRunbook({ kind: "onboarding", state: "requested", teamId: it.id, startedAt: null, anchor: new Date(now + 10 * DAY), tasks: [] });
  });

  afterAll(async () => {
    await temp?.drop();
  });

  it("counts every runbook for an admin", async () => {
    const o = await runbookReports.runbookOverview(admin, range());
    expect(o.started).toBe(3);
    expect(o.completed).toBe(1);
    expect(o.timeToReady).toEqual({ median: 2 * 86_400, n: 1 });
    expect(o.day1Readiness).toEqual({ numerator: 1, denominator: 2, rate: 0.5 });
    expect(o.accessRemoval).toEqual({ median: 2 * 3_600, n: 1 });
    expect(o.open).toEqual({ requested: 1, active: 2 });
    expect(await runbookReports.hasRunbooks(admin)).toBe(true);
  });

  it("shows a department agent only their department's runbooks, never a confidential one they're not on", async () => {
    const it = await runbookReports.runbookOverview(itAgent, range());
    // A and D; not HR's B, and not the confidential C even though it's in IT.
    expect(it.started).toBe(1);
    expect(it.completed).toBe(0);
    expect(it.day1Readiness).toEqual({ numerator: 1, denominator: 1, rate: 1 });
    expect(it.accessRemoval).toEqual({ median: null, n: 0 });
    expect(it.open).toEqual({ requested: 1, active: 1 });

    // The HR agent sees B through their department and C because they're its assignee.
    const hr = await runbookReports.runbookOverview(hrAgent, range());
    expect(hr.started).toBe(2);
    expect(hr.completed).toBe(1);
    expect(hr.day1Readiness).toEqual({ numerator: 0, denominator: 1, rate: 0 });
    expect(hr.accessRemoval.n).toBe(1);
  });

  it("counts overdue tasks by department, scoped by the tasks themselves", async () => {
    const admins = await runbookReports.overdueTasksByDepartment(admin, range());
    expect(admins.map((r) => [r.label, r.count])).toEqual([
      ["IT", 2],
      ["HR", 1],
    ]);
    // C's overdue step is confidential and unassigned: the IT agent doesn't see it.
    expect((await runbookReports.overdueTasksByDepartment(itAgent, range())).map((r) => [r.teamId, r.count])).toEqual([[ids.it, 1]]);
    expect((await runbookReports.overdueTasksByDepartment(hrAgent, range())).map((r) => [r.teamId, r.count])).toEqual([[ids.hr, 1]]);
  });

  it("applies the field filters to the runbook ticket", async () => {
    expect((await runbookReports.runbookOverview(admin, { ...range(), team: [ids.hr] })).started).toBe(1);
    expect((await runbookReports.runbookOverview(admin, { ...range(), runbookKind: ["offboarding"] })).started).toBe(1);
    expect((await runbookReports.runbookOverview(admin, { ...range(), confidential: false })).open).toEqual({ requested: 1, active: 2 });
    expect((await runbookReports.runbookOverview(admin, { ...range(), confidential: true })).accessRemoval.n).toBe(1);
  });

  it("runs the runbook metrics in the report builder, scoped the same way", async () => {
    const byState = await reports.runReport(admin, { metric: "runbooks_open", chart: "bar", groupBy: "runbook_state" });
    expect(byState.metric.noun).toBe("runbook");
    expect(byState.groups.map((g) => [g.label, g.value])).toEqual([
      ["Active", 2],
      ["Requested", 1],
    ]);
    expect((await reports.runReport(itAgent, { metric: "runbooks_open", chart: "number" })).total.value).toBe(2);

    const overdue = await reports.runReport(itAgent, { metric: "runbook_tasks_overdue", chart: "bar", groupBy: "team" });
    expect(overdue.groups.map((g) => [g.key, g.value])).toEqual([[ids.it, 1]]);
    expect((await reports.runReport(admin, { metric: "runbook_tasks_overdue", chart: "number" })).total.value).toBe(3);

    const started = await reports.runReport(admin, { metric: "runbooks_started", chart: "column", over: "day", range: { preset: "7d" } });
    expect(started.points.reduce((sum, p) => sum + (p.cells[0].value ?? 0), 0)).toBe(3);
    const readyByKind = await reports.runReport(admin, { metric: "runbook_day1_ready_rate", chart: "table", groupBy: "runbook_kind", range: { preset: "7d" } });
    expect(readyByKind.groups).toEqual([{ key: "onboarding", label: "Onboarding", value: 0.5, n: 2 }]);
    expect((await reports.runReport(hrAgent, { metric: "runbook_access_removed_median", chart: "number", range: { preset: "7d" } })).total).toEqual({ value: 7_200, n: 1 });

    // The v1.5 contract takes the same metrics.
    expect((await reports.run(itAgent, { metric: "runbooks_started", from: range().from, to: range().to })).rows).toEqual([{ group: null, value: 1 }]);
  });

  it("links each count to the same runbooks and tasks in the inbox", async () => {
    const { overdueTasksIn, runbooksInState } = await import("@/lib/reports/runbook-links");
    const tickets = await import("./tickets");
    const count = async (actor: Actor, conditions: import("@/lib/workflows/conditions").Conditions) =>
      (await tickets.list(actor, { conditions, limit: 100 })).items.length;
    expect(await count(admin, runbooksInState("active"))).toBe(2);
    expect(await count(admin, runbooksInState("requested"))).toBe(1);
    expect(await count(itAgent, runbooksInState("active"))).toBe(1);
    for (const actor of [admin, itAgent, hrAgent]) {
      for (const row of await runbookReports.overdueTasksByDepartment(actor, range())) {
        expect(await count(actor, overdueTasksIn(row.teamId)), row.label).toBe(row.count);
      }
    }
  });

  it("keeps task tickets out of ticket metrics unless asked, and lets the runbook fields split them", async () => {
    // 4 runbook tickets; the 2 + day1Keys*2 + 2 task tickets only with the task filter.
    expect((await reports.runReport(admin, { metric: "tickets_open", chart: "number" })).total.value).toBe(3);
    const tasksOnly = await reports.runReport(admin, { metric: "tickets_open", chart: "bar", groupBy: "runbook_kind", filters: { isRunbookTask: true } });
    expect(tasksOnly.groups.map((g) => [g.key, g.value])).toEqual([
      ["onboarding", 2],
      ["offboarding", 1],
    ]);
    const overdueTasks = await reports.runReport(admin, { metric: "tickets_open", chart: "number", filters: { isRunbookTask: true, due: "overdue" } });
    expect(overdueTasks.total.value).toBe(3);
    const viaRunbook = await reports.runReport(admin, { metric: "tickets_open", chart: "bar", groupBy: "created_via", filters: { isRunbookTask: "any" } });
    expect(viaRunbook.groups.map((g) => g.label)).toEqual(["A runbook"]);
  });
});
