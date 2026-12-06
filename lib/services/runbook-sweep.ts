// The runbook part of the background sweep (/api/internal/sweep, Rule 5):
// 1. Overdue tasks, once per due date: a task_overdue event, an email to the
//    task's owner, and the runbook.task_overdue workflows.
// 2. Readiness, two business days before an onboarding's start date, once
//    per start date: runbook.ready when every Day-1 task is done, otherwise
//    runbook.at_risk and an email listing what's left to the runbook's
//    assignee and its department's leads.
// 3. Stakeholder task links that have come due.
//
// Running it twice in a row changes nothing the second time: each step is
// keyed on what it already did (an event, or a job's idempotency key).

import "server-only";
import { and, eq, gt, inArray, isNotNull, lt, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { jobs, runbookTemplateTasks, runbooks, teams, ticketEvents, tickets, users } from "@/lib/db/schema";
import { systemActor } from "@/lib/auth/actor";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { addBusinessDays } from "@/lib/runbooks/business-days";
import { localDateOf } from "@/lib/runbooks/task-links";
import { WORKFLOW_RUN_JOB } from "@/lib/workflows/engine";
import type { WorkflowTrigger } from "@/lib/workflows/rule";
import type { Tx } from "./messages";
import { queueAgentNotification } from "./notifications";
import { formatDue, notifyOwners, runbookCalendar, sendDueLinks } from "./runbook-tasks";
import { teamLeadIds } from "./teams";

export type SweepRunbooksResult = { overdue: number; ready: number; atRisk: number; linksSent: number };

/** Readiness is checked this many business days before the start date. */
export const READINESS_BUSINESS_DAYS = 2;

const DONE = ["resolved", "closed"] as const;

export async function sweepRunbooks({ now = new Date(), limit = 200 }: { now?: Date; limit?: number } = {}): Promise<SweepRunbooksResult> {
  const overdue = await markOverdue(now, limit);
  const { ready, atRisk } = await checkReadiness(now);
  const linkTasks = await sendDueLinks(now);
  // Send the link emails now rather than at the next run.
  const { runTicketJobs } = await import("./intake");
  for (const taskId of linkTasks) await runTicketJobs(taskId);
  return { overdue, ready, atRisk, linksSent: linkTasks.length };
}

/** A workflow run as a job (retried by the sweep like any other). The key makes it once-only. */
async function queueWorkflowRun(tx: Tx, ticketId: string, trigger: WorkflowTrigger, eventKey: string): Promise<boolean> {
  const rows = await tx
    .insert(jobs)
    .values({ type: WORKFLOW_RUN_JOB, payload: { ticketId, trigger, eventKey }, idempotencyKey: `workflows:${eventKey}` })
    .onConflictDoNothing({ target: jobs.idempotencyKey })
    .returning({ id: jobs.id });
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// 1. Overdue

async function markOverdue(now: Date, limit: number): Promise<number> {
  const db = getDb();
  // Open, workable tasks of active runbooks past their due time, not yet
  // marked overdue for that due time. A blocked task isn't marked: its owner
  // can't act yet. It's marked on the first run after it unblocks.
  const notMarked = sql`not exists (
    select 1 from ${ticketEvents}
    where ${ticketEvents.ticketId} = ${tickets.id}
      and ${ticketEvents.type} = 'task_overdue'
      and (${ticketEvents.meta} ->> 'dueAt')::timestamptz = ${tickets.dueAt}
  )`;
  const candidates = await db
    .select({ id: tickets.id })
    .from(tickets)
    .innerJoin(runbooks, eq(runbooks.id, tickets.runbookId))
    .where(
      and(
        isNotNull(tickets.taskKey),
        isNotNull(tickets.dueAt),
        lt(tickets.dueAt, now),
        eq(tickets.blocked, false),
        notInArray(tickets.status, [...DONE]),
        eq(runbooks.state, "active"),
        notMarked,
      ),
    )
    .orderBy(tickets.dueAt)
    .limit(limit);

  let marked = 0;
  for (const { id } of candidates) {
    const touched = await db.transaction(async (tx) => {
      // Another sweep may be on this task right now: skip it rather than wait.
      const [task] = await tx
        .select({ id: tickets.id, number: tickets.number, teamId: tickets.teamId, assigneeId: tickets.assigneeId, dueAt: tickets.dueAt })
        .from(tickets)
        .where(and(eq(tickets.id, id), notInArray(tickets.status, [...DONE]), eq(tickets.blocked, false), isNotNull(tickets.dueAt), lt(tickets.dueAt, now), notMarked))
        .for("update", { skipLocked: true });
      if (!task?.dueAt) return false;
      const dueAt = task.dueAt.toISOString();
      await writeTicketEvent(tx, systemActor(), { ticketId: task.id, type: "task_overdue", meta: { dueAt } });
      await notifyOwners(tx, task, "runbook_task_overdue", `overdue:${task.id}:${dueAt}`);
      await queueWorkflowRun(tx, task.id, "runbook.task_overdue", `runbook.task_overdue:${task.id}:${dueAt}`);
      return true;
    });
    if (touched) marked += 1;
  }
  return marked;
}

// ---------------------------------------------------------------------------
// 2. Readiness

async function checkReadiness(now: Date): Promise<{ ready: number; atRisk: number }> {
  const db = getDb();
  const calendar = await runbookCalendar(db);
  const today = localDateOf(now, calendar.timezone);
  // Active onboardings starting after today (a cheap first cut; the business-day window is checked below).
  const upcoming = await db
    .select({
      id: runbooks.id,
      anchorDate: runbooks.anchorDate,
      templateId: runbooks.templateId,
      templateVersion: runbooks.templateVersion,
      ticketId: runbooks.ticketId,
      number: tickets.number,
      teamId: tickets.teamId,
      assigneeId: tickets.assigneeId,
      subject: tickets.subject,
    })
    .from(runbooks)
    .innerJoin(tickets, eq(tickets.id, runbooks.ticketId))
    .where(and(eq(runbooks.state, "active"), eq(runbooks.kind, "onboarding"), gt(runbooks.anchorDate, today)));

  let ready = 0;
  let atRisk = 0;
  for (const runbook of upcoming) {
    if (today < addBusinessDays(runbook.anchorDate, -READINESS_BUSINESS_DAYS, calendar)) continue;
    const outcome = await db.transaction(async (tx) => {
      const left = await unfinishedDay1Tasks(tx, runbook);
      const trigger: WorkflowTrigger = left.length === 0 ? "runbook.ready" : "runbook.at_risk";
      // One check per runbook and start date: the workflow job's key is the
      // marker. Moving the start date gives the new date its own check.
      const first = await queueWorkflowRun(tx, runbook.ticketId, trigger, `runbook.readiness:${runbook.id}:${runbook.anchorDate}`);
      if (!first) return null;
      if (left.length > 0) {
        const lines = [
          `Starts ${runbook.anchorDate}. Not done yet:`,
          ...left.map((t) => `- #${t.number} ${t.subject}${t.dueAt ? ` (due ${formatDue(t.dueAt, calendar.timezone)})` : ""}`),
        ];
        await notifyReadiness(tx, runbook, lines);
      }
      return trigger;
    });
    if (outcome === "runbook.ready") ready += 1;
    if (outcome === "runbook.at_risk") atRisk += 1;
  }
  return { ready, atRisk };
}

/** Day-1 tasks (the template step says so) that aren't done. */
async function unfinishedDay1Tasks(tx: Tx, runbook: { id: string; templateId: string | null; templateVersion: number | null }) {
  if (!runbook.templateId || !runbook.templateVersion) return [];
  return tx
    .select({ number: tickets.number, subject: tickets.subject, dueAt: tickets.dueAt })
    .from(tickets)
    .innerJoin(
      runbookTemplateTasks,
      and(
        eq(runbookTemplateTasks.templateId, runbook.templateId),
        eq(runbookTemplateTasks.version, runbook.templateVersion),
        eq(runbookTemplateTasks.key, tickets.taskKey),
      ),
    )
    .where(and(eq(tickets.runbookId, runbook.id), eq(runbookTemplateTasks.day1Blocking, true), notInArray(tickets.status, [...DONE])))
    .orderBy(tickets.dueAt);
}

/** The at-risk email: the runbook's assignee and its department's leads; admins when there's nobody else. */
async function notifyReadiness(
  tx: Tx,
  runbook: { id: string; ticketId: string; number: number; teamId: string | null; assigneeId: string | null; anchorDate: string },
  lines: string[],
) {
  const staff = new Set((await tx.select({ id: users.id }).from(users).where(inArray(users.role, ["agent", "admin"]))).map((u) => u.id));
  const leads = (runbook.teamId ? await teamLeadIds(runbook.teamId, tx) : []).filter((id) => staff.has(id));
  const [department] = runbook.teamId ? await tx.select({ name: teams.name }).from(teams).where(eq(teams.id, runbook.teamId)) : [];
  const wanted: { userId: string; reason: { kind: "assignee" | "department_lead" | "admin"; department?: string } }[] = [];
  const add = (userId: string, reason: (typeof wanted)[number]["reason"]) => {
    if (!wanted.some((w) => w.userId === userId)) wanted.push({ userId, reason });
  };
  if (runbook.assigneeId && staff.has(runbook.assigneeId)) add(runbook.assigneeId, { kind: "assignee" });
  for (const id of leads) add(id, { kind: "department_lead", department: department?.name ?? "" });
  if (wanted.length === 0) {
    for (const admin of await tx.select({ id: users.id }).from(users).where(eq(users.role, "admin"))) add(admin.id, { kind: "admin" });
  }
  for (const person of wanted) {
    // queueAgentNotification skips anyone who can't see the runbook (a confidential one, say).
    await queueAgentNotification(tx, {
      userId: person.userId,
      ticketId: runbook.ticketId,
      ticketNumber: runbook.number,
      type: "runbook_at_risk",
      idempotencyKey: `runbook_at_risk:${runbook.id}:${runbook.anchorDate}:${person.userId}`,
      reason: person.reason,
      lines,
    });
  }
}
