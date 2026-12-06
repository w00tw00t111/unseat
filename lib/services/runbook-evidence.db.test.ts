// The evidence report against a real Postgres: it reads who did each task and
// when from ticket_events (an agent in the app, a stakeholder by emailed
// link), lists approvals and link uses, and follows the same visibility as the
// runbook ticket: another department's agent, and anyone not named on a
// confidential runbook, gets "not found".

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { businessCalendars, jobs, runbookTaskTokens, teamMembers, teams, tickets, users } from "@/lib/db/schema";
import { NotFound } from "@/lib/errors";
import { readOutbox } from "@/lib/adapters/email/capture";
import { addBusinessDays } from "@/lib/runbooks/business-days";
import { hashLinkSecret, localDateOf } from "@/lib/runbooks/task-links";
import { OFFICE_HOURS, type BusinessCalendar } from "@/lib/sla/calendar";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";
const STANDARD_ONBOARDING = "00000000-0000-4000-8000-00000000d001";
const URGENT_OFFBOARDING = "00000000-0000-4000-8000-00000000d003";
const LINK = /https?:\/\/\S+\/t\/([A-Za-z0-9_-]{43})/;
const CALENDAR: BusinessCalendar = { timezone: "America/New_York", weeklyHours: OFFICE_HOURS, holidays: [] };
const today = () => localDateOf(new Date(), CALENDAR.timezone);

const STAKEHOLDERS = [
  { role: "hr" as const, name: "Hiro Tanaka", email: "hiro.tanaka@acme-robotics.example" },
  { role: "manager" as const, name: "Priya Shah", email: "priya.shah@acme-robotics.example" },
];

describe("runbook evidence report", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let runbooks$: typeof import("./runbooks");
  let tasks$: typeof import("./runbook-tasks");
  let notify$: typeof import("@/lib/runbooks/notify");
  let evidence$: typeof import("./runbook-evidence");

  let admin: Actor;
  let sam: { id: string; actor: Actor }; // Service Desk (the default department); starts the runbooks
  let hal: { id: string; actor: Actor }; // HR department only

  async function agent(email: string, name: string, teamId: string) {
    const [u] = await db.insert(users).values({ email, name, role: "agent" }).returning();
    await db.insert(teamMembers).values({ teamId, userId: u.id });
    return { id: u.id, actor: userActor({ id: u.id, role: "agent" }) };
  }

  async function task(runbookId: string, key: string) {
    const [row] = await db.select().from(tickets).where(and(eq(tickets.runbookId, runbookId), eq(tickets.taskKey, key)));
    return row;
  }

  /** Runs the runbook's queued events, then sends the link emails for these tasks and returns their secrets. */
  async function linksFor(runbookId: string, taskIds: string[]): Promise<Map<string, string>> {
    const events = await db.select().from(jobs).where(and(eq(jobs.type, "runbook.event"), sql`${jobs.payload} ->> 'runbookId' = ${runbookId}`));
    for (const job of events) await notify$.runRunbookEventJob(job.payload);
    const since = Date.now();
    const queued = await db.select().from(jobs).where(and(eq(jobs.type, tasks$.TASK_LINK_JOB), inArray(sql<string>`${jobs.payload} ->> 'ticketId'`, taskIds)));
    for (const job of queued) await notify$.runTaskLinkJob(job.payload);
    const mail = (await readOutbox()).filter((m) => Date.parse(m.sentAt) >= since - 1000);
    const secrets = new Map<string, string>();
    for (const job of queued) {
      const { tokenId, ticketId } = job.payload as { tokenId: string; ticketId: string };
      const [token] = await db.select().from(runbookTaskTokens).where(eq(runbookTaskTokens.id, tokenId));
      const email = mail.find((m) => LINK.test(m.text) && hashLinkSecret(m.text.match(LINK)![1]) === token.tokenHash);
      if (email) secrets.set(ticketId, email.text.match(LINK)![1]);
    }
    return secrets;
  }

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-runbook-evidence-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    process.env.APP_SECRET = "runbook-evidence-test-secret-0123456789abcdef";
    process.env.APP_URL = "http://helpdesk.example";
    runbooks$ = await import("./runbooks");
    tasks$ = await import("./runbook-tasks");
    notify$ = await import("@/lib/runbooks/notify");
    evidence$ = await import("./runbook-evidence");
    db = (await import("@/lib/db/client")).getDb();

    await (await import("./sla-engine")).ensureDefaultPolicy(db);
    await db.update(businessCalendars).set({ timezone: CALENDAR.timezone, holidays: [] });
    const [a] = await db.insert(users).values({ email: "dana@acme-robotics.example", name: "Dana Admin", role: "admin" }).returning();
    admin = userActor({ id: a.id, role: "admin" });
    const [hr] = await db.insert(teams).values({ name: "HR", position: 5 }).returning();
    sam = await agent("sam@acme-robotics.example", "Sam Desk", DEFAULT_TEAM);
    hal = await agent("hal@acme-robotics.example", "Hal HR", hr.id);
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("lists who completed each task and when, approvals, link uses and the runbook's history", async () => {
    const anchor = addBusinessDays(today(), 12, CALENDAR);
    const { number, runbookId } = await runbooks$.start(sam.actor, {
      kind: "onboarding",
      templateId: STANDARD_ONBOARDING,
      anchorDate: anchor,
      subject: { name: "Mara Okafor", title: "Robotics technician", department: "Assembly" },
      stakeholders: STAKEHOLDERS,
    });
    const approval = await task(runbookId, "manager_approval");
    const paperwork = await task(runbookId, "hr_paperwork");
    const secrets = await linksFor(runbookId, [approval.id, paperwork.id]);

    // The manager approves by link, HR marks the paperwork done by link,
    // then Sam finishes the laptop in the app and moves the start date.
    await tasks$.completeTaskLink({ secret: secrets.get(approval.id)!, action: "approved" });
    await tasks$.completeTaskLink({ secret: secrets.get(paperwork.id)!, action: "done" });
    const laptop = await task(runbookId, "order_laptop");
    await db.transaction((tx) => runbooks$.completeTask(tx, sam.actor, laptop.id));
    const moved = addBusinessDays(today(), 13, CALENDAR);
    await runbooks$.changeAnchor(sam.actor, { number, anchorDate: moved });

    const report = await evidence$.get(sam.actor, { number });

    expect(report.runbook).toMatchObject({
      ticketNumber: number,
      kind: "onboarding",
      state: "active",
      confidential: false,
      subject: { name: "Mara Okafor", title: "Robotics technician" },
      anchorDate: moved,
      template: { id: STANDARD_ONBOARDING, name: "Standard onboarding", version: 1 },
      progress: { done: 3, total: 13 },
    });
    expect(report.runbook.startedAt).not.toBeNull();
    expect(report.timeZone).toBe("America/New_York");
    expect(report.tasks).toHaveLength(13);

    const byNumber = new Map(report.tasks.map((t) => [t.number, t]));
    expect(byNumber.get(approval.number)).toMatchObject({
      isApproval: true,
      outcome: "approved",
      completedBy: { kind: "stakeholder", label: "Manager (Priya Shah)", email: "priya.shah@acme-robotics.example" },
    });
    expect(byNumber.get(paperwork.number)).toMatchObject({
      outcome: "done",
      completedBy: { kind: "stakeholder", label: "HR (Hiro Tanaka)", email: "hiro.tanaka@acme-robotics.example" },
    });
    expect(byNumber.get(laptop.number)).toMatchObject({ outcome: "done", completedBy: { kind: "agent", label: "Sam Desk", email: null } });
    for (const n of [approval.number, paperwork.number, laptop.number]) expect(byNumber.get(n)!.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // Everything else is still open, with nobody recorded.
    const open = report.tasks.filter((t) => ![approval.number, paperwork.number, laptop.number].includes(t.number));
    expect(open.every((t) => t.outcome === "open" && t.completedBy === null && t.completedAt === null)).toBe(true);

    expect(report.approvals).toEqual([
      expect.objectContaining({ taskNumber: approval.number, decision: "approved", reason: null, decidedBy: expect.objectContaining({ label: "Manager (Priya Shah)" }) }),
    ]);
    expect(report.linkUses.map((u) => [u.taskNumber, u.action, u.usedBy.email])).toEqual([
      [approval.number, "approved", "priya.shah@acme-robotics.example"],
      [paperwork.number, "done", "hiro.tanaka@acme-robotics.example"],
    ]);
    expect(report.history.map((h) => [h.type, h.by.label])).toEqual([
      ["started", "Sam Desk"],
      ["date_changed", "Sam Desk"],
    ]);
    expect(report.history[1].detail).toMatchObject({ from: anchor, to: moved });
    // Plain data, safe to hand to a client component or an API.
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it("is not found for an agent outside the runbook's department, or for a ticket that isn't a runbook", async () => {
    const { number } = await runbooks$.start(sam.actor, {
      kind: "onboarding",
      templateId: STANDARD_ONBOARDING,
      anchorDate: addBusinessDays(today(), 12, CALENDAR),
      subject: { name: "Tomás Rivera" },
      stakeholders: STAKEHOLDERS,
    });
    await expect(evidence$.get(hal.actor, { number })).rejects.toBeInstanceOf(NotFound);
    await expect(evidence$.get(admin, { number })).resolves.toMatchObject({ runbook: { ticketNumber: number } });

    const tickets$ = await import("./tickets");
    const plain = await tickets$.create(sam.actor, { subject: "Printer jams", bodyText: "Again", requesterEmail: "lena@northwind-labs.example" });
    await expect(evidence$.get(sam.actor, { number: plain.number })).rejects.toBeInstanceOf(NotFound);
  });

  it("is not found on a confidential runbook for an agent who isn't named on it, even in its department", async () => {
    const { number } = await runbooks$.start(sam.actor, {
      kind: "offboarding",
      templateId: URGENT_OFFBOARDING,
      anchorDate: addBusinessDays(today(), 2, CALENDAR),
      cutoffTime: "15:00",
      subject: { name: "Rex Halden" },
      stakeholders: STAKEHOLDERS,
    });
    const other = await agent("ola@acme-robotics.example", "Ola Desk", DEFAULT_TEAM);
    await expect(evidence$.get(other.actor, { number })).rejects.toBeInstanceOf(NotFound);
    await expect(evidence$.get(hal.actor, { number })).rejects.toBeInstanceOf(NotFound);
    // Whoever runs it, and admins, still see it.
    await expect(evidence$.get(sam.actor, { number })).resolves.toMatchObject({ runbook: { confidential: true, kind: "offboarding" } });
    await expect(evidence$.get(admin, { number })).resolves.toBeTruthy();
  });

  it("is refused to a requester", async () => {
    const [r] = await db.insert(users).values({ email: "req@acme-robotics.example", name: "Req", role: "requester" }).returning();
    await expect(evidence$.get(userActor({ id: r.id, role: "requester" }), { number: 1 })).rejects.toThrow(/may not reports.read/);
  });
});
