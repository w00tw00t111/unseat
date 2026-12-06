// How runbooks meet the rest of the help desk, against a real Postgres:
// - the ticket list leaves task tickets out unless the filter asks for them;
// - resolving a task in the app (tickets.update) unblocks what waited on it
//   and resolves the runbook once every task is done; the runbook ticket, an
//   open approval and an intake request can't be closed by hand;
// - task tickets never get an SLA, never trigger "we got your message",
//   never email their requester (a reply, a workflow, or mail sent to them);
// - the job runner runs runbook jobs (the first task emails go out);
// - task links stop working once they expire;
// - an urgent offboarding asks for the sweep straight away.
//
// Dates are counted from today in New York office hours (Mon-Fri 08:00-17:00).

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readOutbox } from "@/lib/adapters/email/capture";
import { buildEml } from "@/lib/adapters/email/dev-inbound";
import { systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { getAppSecret } from "@/lib/crypto";
import { closeDb, type Db } from "@/lib/db/client";
import {
  businessCalendars,
  jobs,
  messages,
  notifications,
  runbookTaskTokens,
  runbooks,
  teamMembers,
  ticketEvents,
  tickets,
  users,
  workflowRuns,
  workflows,
} from "@/lib/db/schema";
import { ValidationFailed } from "@/lib/errors";
import { parseEml } from "@/lib/email/parse-eml";
import { addBusinessDays } from "@/lib/runbooks/business-days";
import { linkSecret, localDateOf } from "@/lib/runbooks/task-links";
import { OFFICE_HOURS, type BusinessCalendar } from "@/lib/sla/calendar";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const SUPPORT = "help@acme-robotics.example";
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";
const STANDARD_ONBOARDING = "00000000-0000-4000-8000-00000000d001";
const STANDARD_OFFBOARDING = "00000000-0000-4000-8000-00000000d002";
const URGENT_OFFBOARDING = "00000000-0000-4000-8000-00000000d003";
const ACKNOWLEDGE_WORKFLOW = "00000000-0000-4000-8000-00000000b001";

const CALENDAR: BusinessCalendar = { timezone: "America/New_York", weeklyHours: OFFICE_HOURS, holidays: [] };
const today = () => localDateOf(new Date(), CALENDAR.timezone);

const HR = { role: "hr" as const, name: "Hiro Tanaka", email: "hiro.tanaka@acme-robotics.example" };
const STAKEHOLDERS = [HR, { role: "manager" as const, name: "Priya Shah", email: "priya.shah@acme-robotics.example" }];

describe("runbooks and tickets", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let runbooks$: typeof import("./runbooks");
  let tickets$: typeof import("./tickets");
  let intake$: typeof import("./intake");
  let tasks$: typeof import("./runbook-tasks");
  let notify$: typeof import("@/lib/runbooks/notify");

  let sam: { id: string; actor: Actor }; // agent in the default department, starts the runbooks
  let lena: { id: string; email: string }; // leads the default department: department tasks email her

  async function agent(email: string, name: string, role: "member" | "lead" = "member") {
    const [u] = await db.insert(users).values({ email, name, role: "agent" }).returning();
    await db.insert(teamMembers).values({ teamId: DEFAULT_TEAM, userId: u.id, role });
    return { id: u.id, email, actor: userActor({ id: u.id, role: "agent" }) };
  }

  const offboarding = (extra: Record<string, unknown> = {}) => ({
    kind: "offboarding" as const,
    templateId: STANDARD_OFFBOARDING,
    anchorDate: addBusinessDays(today(), 8, CALENDAR),
    cutoffTime: "17:00",
    subject: { name: `Rex Halden ${Math.random().toString(36).slice(2, 6)}` },
    stakeholders: STAKEHOLDERS,
    ...extra,
  });

  const onboarding = () => ({
    kind: "onboarding" as const,
    templateId: STANDARD_ONBOARDING,
    anchorDate: addBusinessDays(today(), 12, CALENDAR),
    subject: { name: `Mara Okafor ${Math.random().toString(36).slice(2, 6)}` },
    stakeholders: STAKEHOLDERS,
  });

  async function task(runbookId: string, key: string) {
    const [row] = await db.select().from(tickets).where(and(eq(tickets.runbookId, runbookId), eq(tickets.taskKey, key)));
    return row;
  }

  async function tasksOf(runbookId: string) {
    return db.select().from(tickets).where(and(eq(tickets.runbookId, runbookId), isNotNull(tickets.taskKey)));
  }

  async function events(ticketId: string, type: string) {
    return db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, ticketId), sql`${ticketEvents.type} = ${type}`));
  }

  async function receive(json: Parameters<typeof buildEml>[0]) {
    const result = await intake$.receiveEmail(systemActor(), await parseEml(buildEml(json)));
    if (result.status !== "stored") throw new Error(`expected stored, got ${JSON.stringify(result)}`);
    await intake$.runTicketJobs(result.ticketId);
    return result;
  }

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-runbook-tickets-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.BLOB_DRIVER = "local";
    process.env.BLOB_LOCAL_DIR = path.join(dataDir, "blob");
    process.env.SUPPORT_EMAIL = SUPPORT;
    process.env.APP_SECRET = "runbook-tickets-test-secret-0123456789abcdef";
    process.env.APP_URL = "http://helpdesk.example";
    // No CRON_SECRET: the urgent kick has no sweep to call, so it makes no request.
    delete process.env.CRON_SECRET;
    runbooks$ = await import("./runbooks");
    tickets$ = await import("./tickets");
    intake$ = await import("./intake");
    tasks$ = await import("./runbook-tasks");
    notify$ = await import("@/lib/runbooks/notify");
    db = (await import("@/lib/db/client")).getDb();

    await (await import("./sla-engine")).ensureDefaultPolicy(db);
    await db.update(businessCalendars).set({ timezone: CALENDAR.timezone, holidays: [] });
    sam = await agent("sam@acme-robotics.example", "Sam Desk");
    lena = await agent("lena@acme-robotics.example", "Lena Lead", "lead");
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("leaves task tickets out of the ticket list unless the filter asks for them", async () => {
    const { number, runbookId } = await runbooks$.start(sam.actor, offboarding());
    const taskNumbers = new Set((await tasksOf(runbookId)).map((t) => t.number));
    const listed = async (input: Parameters<typeof tickets$.list>[1]) => (await tickets$.list(sam.actor, { limit: 100, ...input })).items.map((t) => t.number);

    const plain = await listed({});
    expect(plain).toContain(number);
    expect(plain.filter((n) => taskNumbers.has(n))).toEqual([]);
    const asked = await listed({ conditions: { all: [{ field: "is_runbook_task", op: "eq", value: true }] } });
    expect(new Set(asked.filter((n) => taskNumbers.has(n)))).toEqual(taskNumbers);
    expect(asked).not.toContain(number);
  });

  it("a shared 'Runbooks' view lists requested and running runbooks, never their tasks", async () => {
    // The seeded view's conditions, as written in the migration.
    const conditions = { all: [{ field: "runbook_state", op: "in" as const, value: ["requested", "active"] }] };
    const running = await runbooks$.start(sam.actor, offboarding());
    const requested = await runbooks$.createRequested(systemActor(), {
      kind: "onboarding",
      subject: { name: "Ines Novak" },
      anchorDate: addBusinessDays(today(), 12, CALENDAR),
      hrContact: { name: HR.name, email: HR.email },
    });
    const cancelled = await runbooks$.start(sam.actor, offboarding());
    await runbooks$.cancel(sam.actor, { number: cancelled.number });
    const listed = (await tickets$.list(sam.actor, { limit: 100, conditions })).items.map((t) => t.number);
    expect(listed).toEqual(expect.arrayContaining([running.number, requested.number]));
    expect(listed).not.toContain(cancelled.number);
    const taskNumbers = (await tasksOf(running.runbookId)).map((t) => t.number);
    expect(listed.filter((n) => taskNumbers.includes(n))).toEqual([]);
  });

  it("resolving tasks in the app unblocks what waited, then resolves the runbook; never the runbook by hand before", async () => {
    const { number, runbookId } = await runbooks$.start(sam.actor, offboarding());
    const block = await task(runbookId, "block_signin");
    expect((await task(runbookId, "reset_password")).blocked).toBe(true);

    await tickets$.update(sam.actor, { number: block.number, status: "resolved" });
    const reset = await task(runbookId, "reset_password");
    expect(reset.blocked).toBe(false);
    expect((await events(reset.id, "task_unblocked"))[0]).toMatchObject({ actorType: "user", meta: { after: "block_signin" } });
    expect(await db.select().from(jobs).where(sql`${jobs.payload} ->> 'ticketId' = ${block.id} and ${jobs.payload} ->> 'trigger' = 'runbook.task_completed'`)).toHaveLength(1);

    // The runbook ticket waits for its tasks.
    await expect(tickets$.update(sam.actor, { number, status: "resolved" })).rejects.toMatchObject({
      issues: { status: "Finish or cancel the runbook's open tasks first" },
    });
    await expect(tickets$.update(sam.actor, { number, status: "closed" })).rejects.toBeInstanceOf(ValidationFailed);

    for (const t of await tasksOf(runbookId)) {
      if (t.status !== "resolved") await tickets$.update(sam.actor, { number: t.number, status: "resolved" });
    }
    const [runbook] = await db.select().from(runbooks).where(eq(runbooks.id, runbookId));
    expect(runbook.state).toBe("complete");
    const [parent] = await db.select().from(tickets).where(eq(tickets.number, number));
    expect(parent.status).toBe("resolved");
    expect(await events(parent.id, "runbook_completed")).toHaveLength(1);

    // Reopening a task puts the runbook back in progress.
    await tickets$.update(sam.actor, { number: block.number, status: "open" });
    expect((await db.select().from(runbooks).where(eq(runbooks.id, runbookId)))[0].state).toBe("active");
    expect((await db.select().from(tickets).where(eq(tickets.number, number)))[0].status).toBe("open");
  });

  it("closes an approval only through its decision, and an intake request only by starting or cancelling it", async () => {
    const { runbookId } = await runbooks$.start(sam.actor, onboarding());
    const approval = await task(runbookId, "manager_approval");
    for (const status of ["resolved", "closed"] as const) {
      await expect(tickets$.update(sam.actor, { number: approval.number, status })).rejects.toMatchObject({
        issues: { status: expect.stringContaining("Approve or reject") },
      });
    }
    // Other changes to it are fine.
    await tickets$.update(sam.actor, { number: approval.number, priority: "high" });

    const requested = await runbooks$.createRequested(systemActor(), {
      kind: "onboarding",
      subject: { name: "Tomás Rivera" },
      anchorDate: addBusinessDays(today(), 12, CALENDAR),
      hrContact: { name: HR.name, email: HR.email },
    });
    await expect(tickets$.update(sam.actor, { number: requested.number, status: "resolved" })).rejects.toMatchObject({
      issues: { status: "Start this runbook, or cancel the request" },
    });
    await runbooks$.cancel(sam.actor, { number: requested.number });
    expect((await db.select().from(tickets).where(eq(tickets.number, requested.number)))[0].status).toBe("closed");
  });

  it("never gives a task an SLA, an acknowledgement or an email to its requester", async () => {
    // A rule that would email the requester when a task is done.
    const [rule] = await db
      .insert(workflows)
      .values({
        name: "Tell HR a task is done",
        enabled: true,
        trigger: "runbook.task_completed",
        conditions: { all: [] },
        actions: [{ type: "send_reply_template", body: "Done: {{ticket.subject}}" }],
        position: 50,
      })
      .returning();

    const { number, runbookId } = await runbooks$.start(sam.actor, offboarding());
    await tickets$.runPendingWork(number);
    const block = await task(runbookId, "block_signin");
    const plan = await task(runbookId, "plan_asset_return");
    const mailBefore = (await readOutbox()).length;

    // Status changes run the SLA sync; a task still gets no policy and no dates.
    await tickets$.update(sam.actor, { number: plan.number, status: "pending" });
    await tickets$.update(sam.actor, { number: block.number, status: "resolved" });
    await tickets$.runPendingWork(block.number);
    for (const t of await tasksOf(runbookId)) {
      expect(t).toMatchObject({ slaPolicyId: null, firstResponseDueAt: null, resolutionDueAt: null, slaPausedAt: null });
      expect(await events(t.id, "sla_applied")).toHaveLength(0);
      expect(await events(t.id, "sla_paused")).toHaveLength(0);
    }

    // The workflow ran on the finished task, and skipped its reply.
    const [ran] = await db.select().from(workflowRuns).where(and(eq(workflowRuns.workflowId, rule.id), eq(workflowRuns.ticketId, block.id)));
    expect(JSON.stringify(ran.actionsApplied)).toContain("reply skipped: runbook tasks never email anyone");
    // A reply by hand is refused.
    await expect(tickets$.reply(sam.actor, { number: plan.number, bodyText: "Box is on its way" })).rejects.toMatchObject({
      issues: { bodyText: expect.stringContaining("internal notes only") },
    });

    // HR writes in with the task's number: kept as a note, nothing reopens or runs.
    const fromHr = await receive({ from: `"${HR.name}" <${HR.email}>`, to: SUPPORT, subject: `Re: [#${block.number}]`, text: "Is it done?" });
    expect(fromHr.ticketId).toBe(block.id);
    const [note] = await db.select().from(messages).where(eq(messages.id, fromHr.messageId));
    expect(note).toMatchObject({ visibility: "internal", direction: "in" });
    expect((await task(runbookId, "block_signin")).status).toBe("resolved");
    expect(await db.select().from(jobs).where(and(eq(jobs.type, "ticket.process"), sql`${jobs.payload} ->> 'ticketId' = ${block.id}`))).toHaveLength(0);

    // Lena got a task email (department task, she leads it) and answers it: a note, not an email to HR.
    const [notice] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.ticketId, plan.id), eq(notifications.userId, lena.id), eq(notifications.type, "runbook_task")));
    expect(notice.sentAt).not.toBeNull();
    const answer = await receive({
      from: `"Lena Lead" <${lena.email}>`,
      to: SUPPORT,
      subject: `Re: [#${plan.number}]`,
      text: "Box shipped today.\n\nOn Mon, Acme wrote:\n> A runbook task is ready for you.",
      inReplyTo: notice.emailMessageId,
      references: [notice.emailMessageId],
    });
    expect(answer.ticketId).toBe(plan.id);
    const [kept] = await db.select().from(messages).where(eq(messages.id, answer.messageId));
    expect(kept).toMatchObject({ visibility: "internal", direction: "in", authorType: "agent", authorId: lena.id });
    expect(kept.bodyText).toBe("Box shipped today.");

    // Not one email went to HR, the requester of every task.
    const mail = (await readOutbox()).slice(mailBefore);
    expect(mail.filter((m) => m.to.some((r) => r.address === HR.email))).toEqual([]);
    expect(await db.select().from(messages).where(and(inArray(messages.ticketId, (await tasksOf(runbookId)).map((t) => t.id)), eq(messages.visibility, "public")))).toEqual([]);
    // "We got your message" never ran on a task.
    expect(
      await db.select().from(workflowRuns).where(and(eq(workflowRuns.workflowId, ACKNOWLEDGE_WORKFLOW), inArray(workflowRuns.ticketId, (await tasksOf(runbookId)).map((t) => t.id)))),
    ).toEqual([]);
    await db.update(workflows).set({ enabled: false }).where(eq(workflows.id, rule.id));
  });

  it("never gives a runbook ticket an SLA: requested, started, completed, by intake or by an agent", async () => {
    const noSla = async (number: number) => {
      const [t] = await db.select().from(tickets).where(eq(tickets.number, number));
      expect(t).toMatchObject({ slaPolicyId: null, firstResponseDueAt: null, firstResponseWarnAt: null, resolutionDueAt: null, resolutionWarnAt: null, slaPausedAt: null });
      expect(await events(t.id, "sla_applied")).toHaveLength(0);
      expect((await tickets$.get(sam.actor, { number })).sla.tone).toBe("none");
      return t;
    };

    // From the intake form: requested (with a status change), started, then every task done.
    const requested = await runbooks$.createRequested(systemActor(), {
      kind: "offboarding",
      subject: { name: "Uma Lindqvist" },
      anchorDate: addBusinessDays(today(), 8, CALENDAR),
      cutoffAt: new Date(Date.now() + 8 * 86_400_000).toISOString(),
      hrContact: { name: HR.name, email: HR.email },
    });
    await tickets$.update(sam.actor, { number: requested.number, status: "pending" });
    await tickets$.update(sam.actor, { number: requested.number, status: "open", priority: "urgent" });
    await noSla(requested.number);
    await runbooks$.start(sam.actor, { ...offboarding(), requestedNumber: requested.number, subject: { name: "Uma Lindqvist" } });
    await tickets$.runPendingWork(requested.number);
    await noSla(requested.number);
    for (const t of await tasksOf(requested.runbookId)) await tickets$.update(sam.actor, { number: t.number, status: "resolved" });
    expect((await db.select().from(runbooks).where(eq(runbooks.id, requested.runbookId)))[0].state).toBe("complete");
    expect((await noSla(requested.number)).status).toBe("resolved");

    // Started by an agent, then its status and priority change by hand.
    const direct = await runbooks$.start(sam.actor, offboarding());
    await tickets$.update(sam.actor, { number: direct.number, status: "pending", priority: "high" });
    await tickets$.update(sam.actor, { number: direct.number, status: "open" });
    const directRow = await noSla(direct.number);

    // A row that picked up an SLA before (overdue on both clocks): the
    // inbox shows no countdown, the SLA sweep leaves it alone, and the next
    // sync takes the SLA off, on record.
    const policyId = await (await import("./sla-engine")).ensureDefaultPolicy(db);
    const past = new Date(Date.now() - 60 * 60 * 1000);
    await db
      .update(tickets)
      .set({ slaPolicyId: policyId, firstResponseDueAt: past, firstResponseWarnAt: past, resolutionDueAt: past, resolutionWarnAt: past })
      .where(eq(tickets.id, directRow.id));
    expect((await tickets$.get(sam.actor, { number: direct.number })).sla.tone).toBe("none");
    await (await import("./sla")).sweepSla();
    expect(await events(directRow.id, "sla_warning")).toHaveLength(0);
    expect(await events(directRow.id, "sla_breached")).toHaveLength(0);
    expect(await db.select().from(notifications).where(and(eq(notifications.ticketId, directRow.id), inArray(notifications.type, ["sla_warning", "sla_breached"])))).toEqual([]);

    await tickets$.update(sam.actor, { number: direct.number, priority: "low" });
    await noSla(direct.number);
    const [removed] = await events(directRow.id, "field_changed").then((rows) => rows.filter((e) => e.field === "sla_policy"));
    expect(removed).toMatchObject({ oldValue: policyId, newValue: null, meta: { reason: "runbook", resolutionDueAt: past.toISOString() } });
    // Nothing left to clear: the next sync writes nothing more.
    await tickets$.update(sam.actor, { number: direct.number, priority: "normal" });
    expect((await events(directRow.id, "field_changed")).filter((e) => e.field === "sla_policy")).toHaveLength(1);
  });

  it("the sweep route runs the runbook checks: called twice, one overdue event and one email", async () => {
    const { number, runbookId } = await runbooks$.start(sam.actor, offboarding());
    await tickets$.runPendingWork(number);
    const block = await task(runbookId, "block_signin");
    // Due an hour ago: overdue, and workable (it waits on nothing).
    const dueAt = new Date(Date.now() - 60 * 60 * 1000);
    await db.update(tickets).set({ dueAt }).where(eq(tickets.id, block.id));
    const route = await import("@/app/api/internal/sweep/route");
    const call = () => route.POST(new Request("http://helpdesk.example/api/internal/sweep", { method: "POST", headers: { Authorization: "Bearer sweep-test-secret" } }));
    const mailBefore = (await readOutbox()).length;

    // Without the secret it refuses, and does nothing.
    expect((await call()).status).toBe(503);
    expect(await events(block.id, "task_overdue")).toHaveLength(0);

    process.env.CRON_SECRET = "sweep-test-secret";
    try {
      const first = await call();
      const body = (await first.json()) as { ran: string[]; runbooks: { overdue: number } };
      expect(body.ran).toContain("runbooks");
      expect(body.runbooks.overdue).toBeGreaterThanOrEqual(1);
      expect((await call()).status).toBe(200);
    } finally {
      delete process.env.CRON_SECRET;
    }
    expect(await events(block.id, "task_overdue")).toHaveLength(1);
    const told = await db.select().from(notifications).where(and(eq(notifications.ticketId, block.id), eq(notifications.type, "runbook_task_overdue")));
    expect(told.map((n) => n.userId)).toEqual([lena.id]);
    expect(told[0].sentAt).not.toBeNull();
    const overdueMail = (await readOutbox()).slice(mailBefore).filter((m) => m.to.some((r) => r.address === lena.email) && m.subject.includes(`#${block.number}`));
    expect(overdueMail).toHaveLength(1);
    const flows = await db.select().from(jobs).where(and(eq(jobs.type, "workflows.run"), sql`${jobs.payload} ->> 'ticketId' = ${block.id}`, sql`${jobs.payload} ->> 'trigger' = 'runbook.task_overdue'`));
    expect(flows).toHaveLength(1);
  });

  it("refuses a task link once it has expired", async () => {
    const { runbookId, number } = await runbooks$.start(sam.actor, onboarding());
    // Through the job runner, as after the agent's click: the HR task's link is made.
    await tickets$.runPendingWork(number);
    const paperwork = await task(runbookId, "hr_paperwork");
    const [token] = await db.select().from(runbookTaskTokens).where(eq(runbookTaskTokens.ticketId, paperwork.id));
    const secret = linkSecret(token.id, (await getAppSecret()).secret);
    expect(await tasks$.taskForLink(secret)).toMatchObject({ state: "open" });

    await db.update(runbookTaskTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(runbookTaskTokens.id, token.id));
    expect(await tasks$.taskForLink(secret)).toEqual({ state: "invalid" });
    expect(await tasks$.completeTaskLink({ secret, action: "done" })).toEqual({ ok: false });
    expect((await task(runbookId, "hr_paperwork")).status).toBe("open");
    expect(await events(paperwork.id, "task_link_used")).toHaveLength(0);
  });

  it("asks for the sweep at once for an urgent offboarding, not for a standard one with nothing pending", async () => {
    const urgent = await runbooks$.start(sam.actor, offboarding({ templateId: URGENT_OFFBOARDING, anchorDate: today() }));
    const standard = await runbooks$.start(sam.actor, offboarding());
    expect(await notify$.needsKick(urgent.runbookId, [])).toBe(true);
    expect(await notify$.needsKick(standard.runbookId, [])).toBe(false);

    // Its tasks are confidential, so their department's lead can't see them:
    // the email about the first task goes to Sam, who runs it, not to Lena.
    await tickets$.runPendingWork(urgent.number);
    const block = await task(urgent.runbookId, "block_signin");
    const told = await db.select().from(notifications).where(and(eq(notifications.ticketId, block.id), eq(notifications.type, "runbook_task")));
    expect(told.map((n) => n.userId)).toEqual([sam.id]);
    expect(told[0].sentAt).not.toBeNull();
  });
});
