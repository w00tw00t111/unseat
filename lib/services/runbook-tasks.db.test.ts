// Runbook automation against a real Postgres: what happens once a task can
// be worked on (approval requests, stakeholder links, owner emails), the
// public task link, approvals in the app and by link, and the runbook sweep
// (overdue once per due date, readiness once per start date, links that
// come due, confidential runbooks holding links until their cut-off).
//
// Dates are counted from today in New York office hours (Mon-Fri 08:00-17:00),
// so the notice window and readiness checks are tested against real "now".

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { actions, businessCalendars, jobs, messages, notifications, runbookTaskTokens, teamMembers, teams, ticketEvents, tickets, users } from "@/lib/db/schema";
import { NotFound, ValidationFailed } from "@/lib/errors";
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

describe("runbook tasks", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let runbooks$: typeof import("./runbooks");
  let tasks$: typeof import("./runbook-tasks");
  let sweep$: typeof import("./runbook-sweep");
  let notify$: typeof import("@/lib/runbooks/notify");

  let sam: { id: string; actor: Actor }; // agent in the default department, starts the runbooks
  let hal: { id: string; actor: Actor }; // agent in HR only
  let lead: { id: string }; // leads the default department

  async function agent(email: string, name: string, teamId: string, role: "member" | "lead" = "member") {
    const [u] = await db.insert(users).values({ email, name, role: "agent" }).returning();
    await db.insert(teamMembers).values({ teamId, userId: u.id, role });
    return { id: u.id, actor: userActor({ id: u.id, role: "agent" }) };
  }

  const onboarding = (anchorDate: string, extra: Record<string, unknown> = {}) => ({
    kind: "onboarding" as const,
    templateId: STANDARD_ONBOARDING,
    anchorDate,
    subject: { name: `Mara Okafor ${Math.random().toString(36).slice(2, 6)}` },
    stakeholders: STAKEHOLDERS,
    ...extra,
  });

  async function task(runbookId: string, key: string) {
    const [row] = await db.select().from(tickets).where(and(eq(tickets.runbookId, runbookId), eq(tickets.taskKey, key)));
    return row;
  }

  async function events(ticketId: string, type: string) {
    return db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, ticketId), sql`${ticketEvents.type} = ${type}`));
  }

  async function tokensFor(ticketId: string) {
    return db.select().from(runbookTaskTokens).where(eq(runbookTaskTokens.ticketId, ticketId));
  }

  /** Runs every runbook.event job the runbook queued, as the job runner would. */
  async function runEvents(runbookId: string) {
    const queued = await db.select().from(jobs).where(and(eq(jobs.type, "runbook.event"), sql`${jobs.payload} ->> 'runbookId' = ${runbookId}`));
    for (const job of queued) await notify$.runRunbookEventJob(job.payload);
  }

  /** Sends every queued link email for these tasks and returns the secrets, by task id. */
  async function sendLinks(taskIds: string[]): Promise<Map<string, string>> {
    const since = Date.now();
    const queued = await db.select().from(jobs).where(and(eq(jobs.type, tasks$.TASK_LINK_JOB), inArray(sql<string>`${jobs.payload} ->> 'ticketId'`, taskIds)));
    for (const job of queued) await notify$.runTaskLinkJob(job.payload);
    const secrets = new Map<string, string>();
    const mail = (await readOutbox()).filter((m) => Date.parse(m.sentAt) >= since - 1000);
    for (const job of queued) {
      const { tokenId, ticketId } = job.payload as { tokenId: string; ticketId: string };
      const [token] = await db.select().from(runbookTaskTokens).where(eq(runbookTaskTokens.id, tokenId));
      const email = mail.find((m) => m.to.some((r) => r.address === token.stakeholderEmail) && LINK.test(m.text) && hashLinkSecret(m.text.match(LINK)![1]) === token.tokenHash);
      if (email) secrets.set(ticketId, email.text.match(LINK)![1]);
    }
    return secrets;
  }

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-runbook-tasks-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    process.env.APP_SECRET = "runbook-tasks-test-secret-0123456789abcdef";
    process.env.APP_URL = "http://helpdesk.example";
    runbooks$ = await import("./runbooks");
    tasks$ = await import("./runbook-tasks");
    sweep$ = await import("./runbook-sweep");
    notify$ = await import("@/lib/runbooks/notify");
    db = (await import("@/lib/db/client")).getDb();

    await (await import("./sla-engine")).ensureDefaultPolicy(db);
    await db.update(businessCalendars).set({ timezone: CALENDAR.timezone, holidays: [] });
    const [hr] = await db.insert(teams).values({ name: "HR", position: 5 }).returning();
    sam = await agent("sam@acme-robotics.example", "Sam Desk", DEFAULT_TEAM);
    hal = await agent("hal@acme-robotics.example", "Hal HR", hr.id);
    lead = await agent("lena@acme-robotics.example", "Lena Lead", DEFAULT_TEAM, "lead");
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("on start: an approval request, links for stakeholder tasks inside their window, emails for department tasks", async () => {
    // Twelve business days out: the manager's approval and HR's paperwork
    // (ten days before) are due in two days, inside their five-day window;
    // facilities (three days before) is due in nine, outside it.
    const { runbookId } = await runbooks$.start(sam.actor, onboarding(addBusinessDays(today(), 12, CALENDAR)));
    await runEvents(runbookId);

    const approval = await task(runbookId, "manager_approval");
    const paperwork = await task(runbookId, "hr_paperwork");
    const facilities = await task(runbookId, "facilities_setup");
    const [action] = await db.select().from(actions).where(eq(actions.ticketId, approval.id));
    expect(action).toMatchObject({ type: "approval", status: "proposed", proposedBy: "agent" });
    expect(await events(approval.id, "approval_requested")).toHaveLength(1);

    expect((await tokensFor(approval.id)).map((t) => t.stakeholderEmail)).toEqual(["priya.shah@acme-robotics.example"]);
    expect((await tokensFor(paperwork.id)).map((t) => t.stakeholderEmail)).toEqual(["hiro.tanaka@acme-robotics.example"]);
    // Facilities has nobody named, and is outside the window anyway.
    expect(await tokensFor(facilities.id)).toHaveLength(0);
    expect((await events(paperwork.id, "task_link_sent"))[0].meta).toMatchObject({ stakeholder: { role: "hr", email: "hiro.tanaka@acme-robotics.example" } });

    // Unblocked department tasks? None at start (they all wait on the approval), so no owner emails yet.
    const owners = await db.select().from(notifications).where(eq(notifications.type, "runbook_task"));
    expect(owners.filter((n) => [approval.id, paperwork.id].includes(n.ticketId))).toHaveLength(0);

    // Running the same event again changes nothing.
    await runEvents(runbookId);
    expect(await tokensFor(approval.id)).toHaveLength(1);
    expect(await db.select().from(actions).where(eq(actions.ticketId, approval.id))).toHaveLength(1);
    expect(await events(approval.id, "approval_requested")).toHaveLength(1);
  });

  it("emails a link whose secret is never stored, and the page shows only the task", async () => {
    const { runbookId } = await runbooks$.start(sam.actor, onboarding(addBusinessDays(today(), 12, CALENDAR)));
    await runEvents(runbookId);
    const paperwork = await task(runbookId, "hr_paperwork");
    const secrets = await sendLinks([paperwork.id]);
    const secret = secrets.get(paperwork.id)!;
    expect(secret).toBeDefined();
    // Not in any column of the token row, nor in any job payload.
    const [token] = await tokensFor(paperwork.id);
    expect(JSON.stringify(token)).not.toContain(secret);
    const allJobs = await db.select({ payload: jobs.payload }).from(jobs);
    expect(JSON.stringify(allJobs)).not.toContain(secret);

    const view = await tasks$.taskForLink(secret);
    expect(view).toMatchObject({ state: "open", title: paperwork.subject, isApproval: false, timeZone: "America/New_York" });
    // Opening the page records nothing.
    expect(await events(paperwork.id, "task_link_used")).toHaveLength(0);
    expect(await tasks$.taskForLink("x".repeat(43))).toEqual({ state: "invalid" });
  });

  it("a stakeholder marks a task done by link, once, with a note kept as an internal note", async () => {
    const { runbookId } = await runbooks$.start(sam.actor, onboarding(addBusinessDays(today(), 12, CALENDAR)));
    await runEvents(runbookId);
    const paperwork = await task(runbookId, "hr_paperwork");
    const secret = (await sendLinks([paperwork.id])).get(paperwork.id)!;

    const result = await tasks$.completeTaskLink({ secret, action: "done", note: "Contract signed and filed." });
    expect(result).toMatchObject({ ok: true, action: "done", taskId: paperwork.id });
    expect((await task(runbookId, "hr_paperwork")).status).toBe("resolved");
    const [used] = await events(paperwork.id, "task_link_used");
    expect(used).toMatchObject({ actorType: "system", meta: { action: "done", stakeholder: { role: "hr", email: "hiro.tanaka@acme-robotics.example" } } });
    const [resolved] = await events(paperwork.id, "resolved");
    expect(resolved.meta).toMatchObject({ stakeholder: { role: "hr" } });
    const [note] = await db.select().from(messages).where(and(eq(messages.ticketId, paperwork.id), eq(messages.fromAddress, "hiro.tanaka@acme-robotics.example")));
    expect(note).toMatchObject({ visibility: "internal" });
    expect(note.bodyText).toContain("Contract signed and filed.");

    // The link works once.
    expect(await tasks$.completeTaskLink({ secret, action: "done" })).toEqual({ ok: false });
    expect(await tasks$.taskForLink(secret)).toEqual({ state: "invalid" });
  });

  it("an approval by link: approve unblocks what waited on it; a decision is required", async () => {
    const { runbookId } = await runbooks$.start(sam.actor, onboarding(addBusinessDays(today(), 12, CALENDAR)));
    await runEvents(runbookId);
    const approval = await task(runbookId, "manager_approval");
    const secret = (await sendLinks([approval.id])).get(approval.id)!;
    expect(await tasks$.taskForLink(secret)).toMatchObject({ state: "open", isApproval: true });

    // "Mark done" isn't a decision.
    expect(await tasks$.completeTaskLink({ secret, action: "done" })).toEqual({ ok: false });
    expect(await tasks$.completeTaskLink({ secret, action: "approved" })).toMatchObject({ ok: true, action: "approved" });

    const [action] = await db.select().from(actions).where(eq(actions.ticketId, approval.id));
    expect(action).toMatchObject({ status: "approved", approvedBy: null });
    expect((await events(approval.id, "approval_decided"))[0].meta).toMatchObject({ decision: "approved", stakeholder: { role: "manager" } });
    expect((await task(runbookId, "manager_approval")).status).toBe("resolved");
    expect((await task(runbookId, "order_laptop")).blocked).toBe(false);
    expect((await task(runbookId, "create_account")).blocked).toBe(false);
  });

  it("a rejection needs a reason, keeps dependants on hold and tells the runbook's assignee", async () => {
    const { runbookId, number } = await runbooks$.start(sam.actor, onboarding(addBusinessDays(today(), 12, CALENDAR)));
    await runEvents(runbookId);
    const approval = await task(runbookId, "manager_approval");
    const secret = (await sendLinks([approval.id])).get(approval.id)!;

    await expect(tasks$.completeTaskLink({ secret, action: "rejected" })).rejects.toBeInstanceOf(ValidationFailed);
    expect(await tasks$.completeTaskLink({ secret, action: "rejected", note: "Wrong cost centre." })).toMatchObject({ ok: true });

    expect((await db.select().from(actions).where(eq(actions.ticketId, approval.id)))[0]).toMatchObject({ status: "rejected" });
    expect((await task(runbookId, "order_laptop")).blocked).toBe(true);
    expect((await task(runbookId, "create_account")).blocked).toBe(true);
    const [runbookTicket] = await db.select().from(tickets).where(eq(tickets.number, number));
    const told = await db.select().from(notifications).where(and(eq(notifications.ticketId, runbookTicket.id), eq(notifications.userId, sam.id)));
    expect(told.map((n) => n.type)).toContain("runbook_task");
    expect(JSON.stringify(told[0].meta)).toContain("Wrong cost centre.");
  });

  it("an approval in the app: agents who can see the task decide it, and the stakeholder's link stops working", async () => {
    const { runbookId, number } = await runbooks$.start(sam.actor, onboarding(addBusinessDays(today(), 12, CALENDAR)));
    await runEvents(runbookId);
    const approval = await task(runbookId, "manager_approval");
    const secret = (await sendLinks([approval.id])).get(approval.id)!;

    expect(await tasks$.getApproval(sam.actor, { number: approval.number })).toMatchObject({ status: "proposed", byLink: true });
    expect(await tasks$.getApproval(sam.actor, { number })).toBeNull(); // the runbook ticket isn't an approval
    // Hal (HR only) can't see a Service Desk task: not found, not forbidden.
    await expect(tasks$.decideApproval(hal.actor, { number: approval.number, decision: "approved" })).rejects.toBeInstanceOf(NotFound);
    await expect(tasks$.decideApproval(sam.actor, { number: approval.number, decision: "rejected" })).rejects.toBeInstanceOf(ValidationFailed);

    await tasks$.decideApproval(sam.actor, { number: approval.number, decision: "approved" });
    expect(await tasks$.getApproval(sam.actor, { number: approval.number })).toMatchObject({ status: "approved", decidedBy: "Sam Desk" });
    expect((await db.select().from(actions).where(eq(actions.ticketId, approval.id)))[0].approvedBy).toBe(sam.id);
    expect(await tasks$.taskForLink(secret)).toEqual({ state: "invalid" });
    await expect(tasks$.decideApproval(sam.actor, { number: approval.number, decision: "approved" })).rejects.toThrow();
  });

  it("a confidential urgent offboarding sends no links before its cut-off; the sweep sends them after", async () => {
    // Last day in five business days, access ending at 17:00 then: the
    // manager's task is due at the cut-off and inside its window now.
    const lastDay = addBusinessDays(today(), 5, CALENDAR);
    const { runbookId } = await runbooks$.start(sam.actor, {
      kind: "offboarding",
      templateId: URGENT_OFFBOARDING,
      anchorDate: lastDay,
      cutoffTime: "17:00",
      subject: { name: "Leo Leaver" },
      stakeholders: STAKEHOLDERS,
    });
    await runEvents(runbookId);
    const decisions = await task(runbookId, "manager_decisions");
    expect(decisions.confidential).toBe(true);
    expect(await tokensFor(decisions.id)).toHaveLength(0);

    // Before the cut-off: still nothing.
    const cutoff = decisions.dueAt!;
    await tasks$.sendDueLinks(new Date(cutoff.getTime() - 60_000));
    expect(await tokensFor(decisions.id)).toHaveLength(0);
    // After it: the link goes out, once.
    await tasks$.sendDueLinks(new Date(cutoff.getTime() + 60_000));
    await tasks$.sendDueLinks(new Date(cutoff.getTime() + 120_000));
    expect(await tokensFor(decisions.id)).toHaveLength(1);
  });

  it("cancelling a runbook revokes its live links", async () => {
    const { runbookId, number } = await runbooks$.start(sam.actor, onboarding(addBusinessDays(today(), 12, CALENDAR)));
    await runEvents(runbookId);
    const paperwork = await task(runbookId, "hr_paperwork");
    const secret = (await sendLinks([paperwork.id])).get(paperwork.id)!;
    await runbooks$.cancel(sam.actor, { number, reason: "Offer withdrawn" });
    await runEvents(runbookId);
    expect((await tokensFor(paperwork.id))[0].revokedAt).not.toBeNull();
    expect(await tasks$.taskForLink(secret)).toEqual({ state: "invalid" });
  });

  it("the sweep marks each overdue task once per due date, emails its owner and queues the workflows", async () => {
    const { runbookId } = await runbooks$.start(sam.actor, onboarding(addBusinessDays(today(), 12, CALENDAR)));
    await runEvents(runbookId);
    const approval = await task(runbookId, "manager_approval");
    const blockedTask = await task(runbookId, "order_laptop");
    const later = new Date(approval.dueAt!.getTime() + 60_000);

    await sweep$.sweepRunbooks({ now: later });
    await sweep$.sweepRunbooks({ now: later });
    const overdue = await events(approval.id, "task_overdue");
    expect(overdue).toHaveLength(1);
    expect(overdue[0].meta).toEqual({ dueAt: approval.dueAt!.toISOString() });
    // Its owner is the runbook's assignee (a stakeholder task); emailed once.
    const emails = await db.select().from(notifications).where(and(eq(notifications.ticketId, approval.id), eq(notifications.type, "runbook_task_overdue")));
    expect(emails.map((n) => n.userId)).toEqual([sam.id]);
    const flows = await db.select().from(jobs).where(and(eq(jobs.type, "workflows.run"), sql`${jobs.payload} ->> 'ticketId' = ${approval.id}`, sql`${jobs.payload} ->> 'trigger' = 'runbook.task_overdue'`));
    expect(flows).toHaveLength(1);
    // A blocked task isn't marked overdue (its owner can't act yet).
    expect(await events(blockedTask.id, "task_overdue")).toHaveLength(0);
  });

  it("readiness runs once per start date: at risk with what's left, or ready", async () => {
    // Starts in two business days: inside the readiness window now.
    const anchor = addBusinessDays(today(), 2, CALENDAR);
    const atRisk = await runbooks$.start(sam.actor, onboarding(anchor));
    const ready = await runbooks$.start(sam.actor, onboarding(anchor));
    // Every Day-1 task of the second one is done.
    await db.execute(sql`
      update tickets set status = 'resolved'
      where runbook_id = ${ready.runbookId} and task_key in ('order_laptop', 'create_account', 'add_groups', 'prepare_mfa', 'enroll_device', 'facilities_setup', 'deliver_credentials')`);

    await sweep$.sweepRunbooks();
    await sweep$.sweepRunbooks();
    const flows = async (ticketNumber: number, trigger: string) => {
      const [t] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, ticketNumber));
      return db.select().from(jobs).where(and(eq(jobs.type, "workflows.run"), sql`${jobs.payload} ->> 'ticketId' = ${t.id}`, sql`${jobs.payload} ->> 'trigger' = ${trigger}`));
    };
    expect(await flows(atRisk.number, "runbook.at_risk")).toHaveLength(1);
    expect(await flows(atRisk.number, "runbook.ready")).toHaveLength(0);
    expect(await flows(ready.number, "runbook.ready")).toHaveLength(1);
    expect(await flows(ready.number, "runbook.at_risk")).toHaveLength(0);

    // The at-risk email goes to the assignee and the department's lead, once each, listing what's left.
    const [t] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, atRisk.number));
    const emails = await db.select().from(notifications).where(and(eq(notifications.ticketId, t.id), eq(notifications.type, "runbook_at_risk")));
    expect(emails.map((n) => n.userId).sort()).toEqual([sam.id, lead.id].sort());
    expect(JSON.stringify(emails[0].meta)).toContain("Not done yet");
  });

  it("the starter onboarding has tasks the readiness check looks at", async () => {
    const day1 = await db.execute<{ n: number }>(sql`select count(*)::int as n from runbook_template_tasks where template_id = ${STANDARD_ONBOARDING} and day1_blocking`);
    expect(day1[0].n).toBe(7);
  });
});
