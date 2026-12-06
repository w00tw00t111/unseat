// What happens around a runbook task once it can be worked on (v1.2):
// - an approval task gets its approval request (an `actions` row);
// - a task owned by a stakeholder (HR, the manager, facilities, finance:
//   people without a login) gets an emailed one-task link, once it is close
//   enough to its due date;
// - any other task tells its owner (the assignee, else the department's
//   leads) by email.
// Plus the two ways a task is finished from outside the inbox: the public
// /t/<secret> page and the in-app Approve / Reject card.
//
// lib/services/runbooks.ts owns starting, unblocking and completing; it
// records each fact and queues a `runbook.event` job, and
// lib/runbooks/notify.ts calls in here. Everything here is safe to run twice.

import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, isNull, notInArray } from "drizzle-orm";
import { z } from "zod";
import { systemActor, type Actor } from "@/lib/auth/actor";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import { getAppSecret } from "@/lib/crypto";
import { getDb } from "@/lib/db/client";
import { actions, jobs, messages, runbookStakeholders, runbookTaskTokens, runbookTemplateTasks, runbooks, teams, ticketCollaborators, tickets, users } from "@/lib/db/schema";
import { Conflict, Forbidden, NotFound } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { renderMarkdown } from "@/components/kb/render-markdown";
import type { BusinessCalendar } from "@/lib/sla/calendar";
import {
  confidentialHold,
  hashLinkSecret,
  linkExpiresAt,
  linkSecret,
  looksLikeLinkSecret,
  noticeWindowOpen,
} from "@/lib/runbooks/task-links";
import { TASK_LINK_JOB } from "@/lib/runbooks/jobs";
import type { DbOrTx, Tx } from "./messages";
import { queueAgentNotification, type NotificationReason, type NotificationType } from "./notifications";
import { completeTask } from "./runbooks";
import { parseInput } from "./shared";
import { loadSlaConfig } from "./sla-engine";
import { teamLeadIds } from "./teams";

/** The job that emails one stakeholder their task link (declared with the other runbook jobs). */
export { TASK_LINK_JOB };
export const TaskLinkJobPayload = z.object({
  tokenId: z.string().uuid(),
  /** The task ticket, so the request that queued it sends it straight away. */
  ticketId: z.string().uuid(),
});

const DONE = ["resolved", "closed"] as const;
const isDone = (status: string) => (DONE as readonly string[]).includes(status);

export const STAKEHOLDER_LABEL: Record<string, string> = { hr: "HR", manager: "Manager", facilities: "Facilities", finance: "Finance" };

/** The business calendar due dates are counted in (the same one runbooks.ts uses). */
export async function runbookCalendar(db: DbOrTx): Promise<BusinessCalendar> {
  return (await loadSlaConfig(db)).fallbackCalendar.calendar;
}

// ---------------------------------------------------------------------------
// Loading one task with everything around it

type TaskContext = {
  task: {
    id: string;
    number: number;
    subject: string;
    status: string;
    blocked: boolean;
    dueAt: Date | null;
    confidential: boolean;
    teamId: string | null;
    assigneeId: string | null;
    taskKey: string;
  };
  runbook: {
    id: string;
    kind: "onboarding" | "offboarding";
    state: string;
    cutoffAt: Date | null;
    timezone: string | null;
    ticketId: string;
    ticketNumber: number;
    teamId: string | null;
    assigneeId: string | null;
  };
  /** The template step the task was made from (null if the template is gone). */
  step: { title: string; bodyMd: string; ownerKind: string; stakeholderRole: string | null; isApproval: boolean } | null;
  /** The person the task's stakeholder role points at, when it's a stakeholder task. */
  stakeholder: { role: string; name: string | null; email: string } | null;
};

async function loadTaskContext(tx: DbOrTx, where: { id: string } | { number: number }, lock = false): Promise<TaskContext | null> {
  const query = tx
    .select({
      id: tickets.id,
      number: tickets.number,
      subject: tickets.subject,
      status: tickets.status,
      blocked: tickets.blocked,
      dueAt: tickets.dueAt,
      confidential: tickets.confidential,
      teamId: tickets.teamId,
      assigneeId: tickets.assigneeId,
      taskKey: tickets.taskKey,
      runbookId: tickets.runbookId,
    })
    .from(tickets)
    .where("id" in where ? eq(tickets.id, where.id) : eq(tickets.number, where.number));
  // FOR NO KEY UPDATE: see lib/services/ticket-lock.ts.
  const [task] = lock ? await query.for("no key update") : await query;
  if (!task?.taskKey || !task.runbookId) return null;

  const [runbook] = await tx
    .select({
      id: runbooks.id,
      kind: runbooks.kind,
      state: runbooks.state,
      cutoffAt: runbooks.cutoffAt,
      timezone: runbooks.timezone,
      templateId: runbooks.templateId,
      templateVersion: runbooks.templateVersion,
      ticketId: runbooks.ticketId,
      ticketNumber: tickets.number,
      teamId: tickets.teamId,
      assigneeId: tickets.assigneeId,
    })
    .from(runbooks)
    .innerJoin(tickets, eq(tickets.id, runbooks.ticketId))
    .where(eq(runbooks.id, task.runbookId));
  if (!runbook) return null;

  const [step] =
    runbook.templateId && runbook.templateVersion
      ? await tx
          .select({
            title: runbookTemplateTasks.title,
            bodyMd: runbookTemplateTasks.bodyMd,
            ownerKind: runbookTemplateTasks.ownerKind,
            stakeholderRole: runbookTemplateTasks.ownerStakeholderRole,
            isApproval: runbookTemplateTasks.isApproval,
          })
          .from(runbookTemplateTasks)
          .where(
            and(
              eq(runbookTemplateTasks.templateId, runbook.templateId),
              eq(runbookTemplateTasks.version, runbook.templateVersion),
              eq(runbookTemplateTasks.key, task.taskKey),
            ),
          )
      : [];

  let stakeholder: TaskContext["stakeholder"] = null;
  if (step?.ownerKind === "stakeholder") {
    const role = step.stakeholderRole ?? "manager";
    const [person] = await tx
      .select({ role: runbookStakeholders.role, name: runbookStakeholders.name, email: runbookStakeholders.email })
      .from(runbookStakeholders)
      .where(and(eq(runbookStakeholders.runbookId, runbook.id), eq(runbookStakeholders.role, role)));
    stakeholder = person ?? null;
  }

  return {
    task: { ...task, taskKey: task.taskKey },
    runbook: {
      id: runbook.id,
      kind: runbook.kind,
      state: runbook.state,
      cutoffAt: runbook.cutoffAt,
      timezone: runbook.timezone,
      ticketId: runbook.ticketId,
      ticketNumber: runbook.ticketNumber,
      teamId: runbook.teamId,
      assigneeId: runbook.assigneeId,
    },
    step: step ?? null,
    stakeholder,
  };
}

/** Whether the task can be worked on right now. */
function workable(ctx: TaskContext): boolean {
  return ctx.runbook.state === "active" && !ctx.task.blocked && !isDone(ctx.task.status);
}

// ---------------------------------------------------------------------------
// Owners

type Owner = { userId: string; reason: NotificationReason };

/**
 * The ticket's assignee; else its department's leads (staff only). A
 * confidential ticket with no assignee is hidden from its department, so the
 * people added to it (whoever runs the runbook) hear about it too; anyone
 * who can't see it is skipped by queueAgentNotification.
 */
async function ownersOf(tx: DbOrTx, ticket: { id: string; teamId: string | null; assigneeId: string | null }): Promise<Owner[]> {
  if (ticket.assigneeId) return [{ userId: ticket.assigneeId, reason: { kind: "assignee" } }];
  const owners: Owner[] = [];
  if (ticket.teamId) {
    const leads = await teamLeadIds(ticket.teamId, tx);
    if (leads.length > 0) {
      const [department] = await tx.select({ name: teams.name }).from(teams).where(eq(teams.id, ticket.teamId));
      const staff = await tx.select({ id: users.id }).from(users).where(and(inArray(users.id, leads), inArray(users.role, ["agent", "admin"])));
      owners.push(...staff.map((s): Owner => ({ userId: s.id, reason: { kind: "department_lead", department: department?.name ?? "" } })));
    }
  }
  const [row] = await tx.select({ confidential: tickets.confidential }).from(tickets).where(eq(tickets.id, ticket.id));
  if (row?.confidential) {
    const added = await tx.select({ userId: ticketCollaborators.userId }).from(ticketCollaborators).where(eq(ticketCollaborators.ticketId, ticket.id));
    for (const { userId } of added) if (!owners.some((o) => o.userId === userId)) owners.push({ userId, reason: { kind: "collaborator" } });
  }
  return owners;
}

/**
 * Email a ticket's owners. `key` makes it once-only per thing that happened
 * (queueAgentNotification also skips anyone who can't see the ticket).
 */
export async function notifyOwners(
  tx: Tx,
  ticket: { id: string; number: number; teamId: string | null; assigneeId: string | null },
  type: NotificationType,
  key: string,
  lines?: string[],
): Promise<number> {
  let queued = 0;
  for (const owner of await ownersOf(tx, ticket)) {
    const job = await queueAgentNotification(tx, {
      userId: owner.userId,
      ticketId: ticket.id,
      ticketNumber: ticket.number,
      type,
      idempotencyKey: `${type}:${key}:${owner.userId}`,
      reason: owner.reason,
      ...(lines?.length ? { lines } : {}),
    });
    if (job) queued += 1;
  }
  return queued;
}

// ---------------------------------------------------------------------------
// A task that can be worked on

/**
 * Call for a task that has just become workable (at start, or when the
 * tasks it waited on are done), inside a transaction. Idempotent.
 */
export async function prepareTask(tx: Tx, taskId: string, now = new Date()): Promise<void> {
  const ctx = await loadTaskContext(tx, { id: taskId }, true);
  if (!ctx || !workable(ctx)) return;
  if (ctx.step?.isApproval) await ensureApproval(tx, ctx);
  if (ctx.step?.ownerKind === "stakeholder") {
    // No email to the owner: the runbook's assignee watches the task, and
    // the stakeholder gets the link (now, or from the sweep when it's due).
    await issueLinkIfDue(tx, ctx, now, await runbookCalendar(tx));
    return;
  }
  await notifyOwners(tx, ctx.task, "runbook_task", `ready:${ctx.task.id}`);
}

async function ensureApproval(tx: Tx, ctx: TaskContext): Promise<string> {
  const [existing] = await tx
    .select({ id: actions.id })
    .from(actions)
    .where(and(eq(actions.ticketId, ctx.task.id), eq(actions.type, "approval")))
    .orderBy(desc(actions.createdAt))
    .limit(1);
  if (existing) return existing.id;
  const [row] = await tx
    .insert(actions)
    .values({
      ticketId: ctx.task.id,
      type: "approval",
      proposedBy: "agent",
      payload: { runbookId: ctx.runbook.id, taskKey: ctx.task.taskKey, title: ctx.step?.title ?? ctx.task.subject },
    })
    .returning({ id: actions.id });
  await writeTicketEvent(tx, systemActor(), {
    ticketId: ctx.task.id,
    type: "approval_requested",
    meta: { actionId: row.id, by: ctx.stakeholder ? "link" : "app", ...(ctx.stakeholder ? { stakeholderRole: ctx.stakeholder.role } : {}) },
  });
  return row.id;
}

/**
 * Send the stakeholder their link if it's time: the task is workable, the
 * notice window has opened, a confidential runbook is past its cut-off, and
 * no live link exists. Returns whether one was queued. The task row must be
 * locked by the caller (two sweeps can't both send).
 */
async function issueLinkIfDue(tx: Tx, ctx: TaskContext, now: Date, calendar: BusinessCalendar): Promise<boolean> {
  if (!ctx.stakeholder || !workable(ctx)) return false;
  if (confidentialHold(now, { confidential: ctx.task.confidential, cutoffAt: ctx.runbook.cutoffAt })) return false;
  if (!noticeWindowOpen(now, ctx.task.dueAt, calendar)) return false;
  const [live] = await tx
    .select({ id: runbookTaskTokens.id })
    .from(runbookTaskTokens)
    .where(
      and(
        eq(runbookTaskTokens.ticketId, ctx.task.id),
        isNull(runbookTaskTokens.usedAt),
        isNull(runbookTaskTokens.revokedAt),
        gt(runbookTaskTokens.expiresAt, now),
      ),
    )
    .limit(1);
  if (live) return false;

  const tokenId = randomUUID();
  const { secret: appSecret } = await getAppSecret();
  await tx.insert(runbookTaskTokens).values({
    id: tokenId,
    ticketId: ctx.task.id,
    stakeholderEmail: ctx.stakeholder.email,
    tokenHash: hashLinkSecret(linkSecret(tokenId, appSecret)),
    expiresAt: linkExpiresAt(now),
  });
  await tx
    .insert(jobs)
    .values({ type: TASK_LINK_JOB, payload: { tokenId, ticketId: ctx.task.id }, idempotencyKey: `${TASK_LINK_JOB}:${tokenId}` })
    .onConflictDoNothing({ target: jobs.idempotencyKey });
  await writeTicketEvent(tx, systemActor(), {
    ticketId: ctx.task.id,
    type: "task_link_sent",
    meta: { tokenId, stakeholder: { role: ctx.stakeholder.role, email: ctx.stakeholder.email } },
  });
  return true;
}

/**
 * The sweep's part: send every stakeholder link that has come due (the notice
 * window opened, or a confidential runbook passed its cut-off). Returns how
 * many it queued, and the tasks they're for (to send them straight away).
 */
export async function sendDueLinks(now = new Date(), limit = 100): Promise<string[]> {
  const db = getDb();
  // Candidates: workable stakeholder tasks of active runbooks with no live link.
  const candidates = await db
    .select({ id: tickets.id })
    .from(tickets)
    .innerJoin(runbooks, eq(runbooks.id, tickets.runbookId))
    .innerJoin(
      runbookTemplateTasks,
      and(
        eq(runbookTemplateTasks.templateId, runbooks.templateId),
        eq(runbookTemplateTasks.version, runbooks.templateVersion),
        eq(runbookTemplateTasks.key, tickets.taskKey),
      ),
    )
    .where(
      and(
        isNotNull(tickets.taskKey),
        eq(tickets.blocked, false),
        notInArray(tickets.status, [...DONE]),
        eq(runbooks.state, "active"),
        eq(runbookTemplateTasks.ownerKind, "stakeholder"),
      ),
    )
    .limit(limit * 4);
  if (candidates.length === 0) return [];
  const calendar = await runbookCalendar(db);
  const sent: string[] = [];
  for (const { id } of candidates) {
    if (sent.length >= limit) break;
    const queued = await db.transaction(async (tx) => {
      const ctx = await loadTaskContext(tx, { id }, true);
      return ctx ? issueLinkIfDue(tx, ctx, now, calendar) : false;
    });
    if (queued) sent.push(id);
  }
  return sent;
}

/** Links for these tasks stop working (a cancelled runbook, an approval decided in the app). */
export async function revokeLinks(tx: DbOrTx, taskIds: string[], now = new Date()): Promise<void> {
  if (taskIds.length === 0) return;
  await tx
    .update(runbookTaskTokens)
    .set({ revokedAt: now })
    .where(and(inArray(runbookTaskTokens.ticketId, taskIds), isNull(runbookTaskTokens.usedAt), isNull(runbookTaskTokens.revokedAt)));
}

/** Every task of a runbook (for revoking on cancel). */
export async function runbookTaskIds(db: DbOrTx, runbookId: string): Promise<string[]> {
  const rows = await db
    .select({ id: tickets.id })
    .from(tickets)
    .where(and(eq(tickets.runbookId, runbookId), isNotNull(tickets.taskKey)));
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------------------
// Approvals

export type ApprovalDecision = "approved" | "rejected";

/**
 * Record the decision and finish the task. A rejection leaves the tasks
 * waiting on it blocked and tells the runbook's assignee (else its
 * department's leads) which tasks are on hold and why.
 */
async function decideInTx(
  tx: Tx,
  actor: Actor,
  ctx: TaskContext,
  decision: ApprovalDecision,
  reason: string | null,
  by: { label: string; meta: Record<string, unknown> },
  now: Date,
): Promise<void> {
  const actionId = await ensureApproval(tx, ctx);
  const [action] = await tx.select({ status: actions.status }).from(actions).where(eq(actions.id, actionId)).for("update");
  if (action?.status !== "proposed") throw new Conflict("This approval was already decided.");
  await tx
    .update(actions)
    .set({
      status: decision,
      approvedBy: actor.type === "user" ? actor.id : null,
      executedAt: now,
      result: { decision, reason, by: by.meta },
      updatedAt: now,
    })
    .where(eq(actions.id, actionId));
  await writeTicketEvent(tx, actor, {
    ticketId: ctx.task.id,
    type: "approval_decided",
    meta: { actionId, decision, ...(reason ? { reason } : {}), ...by.meta },
  });
  const { pausedTaskIds } = await completeTask(tx, actor, ctx.task.id, {
    rejected: decision === "rejected",
    meta: { decision, ...(reason ? { reason } : {}), ...by.meta },
  });
  // Nobody can still use a link for a decided approval.
  await revokeLinks(tx, [ctx.task.id], now);
  if (decision !== "rejected") return;

  const paused = pausedTaskIds.length
    ? await tx.select({ number: tickets.number, subject: tickets.subject }).from(tickets).where(inArray(tickets.id, pausedTaskIds))
    : [];
  const lines = [
    `Rejected by ${by.label}: ${ctx.task.subject}`,
    ...(reason ? [`Reason: ${reason}`] : []),
    ...(paused.length ? ["These tasks stay on hold until someone decides what to do:", ...paused.map((p) => `- #${p.number} ${p.subject}`)] : []),
  ];
  await notifyOwners(
    tx,
    { id: ctx.runbook.ticketId, number: ctx.runbook.ticketNumber, teamId: ctx.runbook.teamId, assigneeId: ctx.runbook.assigneeId },
    "runbook_task",
    `rejected:${ctx.task.id}`,
    lines,
  );
}

export const DecideApprovalInput = z
  .object({
    number: z.number().int().positive(),
    decision: z.enum(["approved", "rejected"]),
    reason: z.string().trim().max(2000).optional(),
  })
  .refine((v) => v.decision === "approved" || (v.reason ?? "").length > 0, { message: "Say why you're rejecting it.", path: ["reason"] });

export type ApprovalDto = {
  status: "proposed" | "approved" | "rejected";
  reason: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  /** True when it waits on a stakeholder's emailed link (an agent may still decide it here). */
  byLink: boolean;
};

/** The approval on a task ticket, for the card; null when the task isn't an approval. */
export async function getApproval(actor: Actor, input: { number: number }): Promise<ApprovalDto | null> {
  const db = getDb();
  const ctx = await loadTaskContext(db, { number: input.number });
  if (!ctx?.step?.isApproval) return null;
  await assertTicketVisible(actor, { id: ctx.task.id, teamId: ctx.task.teamId, assigneeId: ctx.task.assigneeId, confidential: ctx.task.confidential }, db);
  const [action] = await db
    .select({ status: actions.status, result: actions.result, executedAt: actions.executedAt, approvedBy: users.name })
    .from(actions)
    .leftJoin(users, eq(users.id, actions.approvedBy))
    .where(and(eq(actions.ticketId, ctx.task.id), eq(actions.type, "approval")))
    .orderBy(desc(actions.createdAt))
    .limit(1);
  const result = (action?.result ?? {}) as { reason?: string | null; by?: { stakeholder?: { role?: string; email?: string } } };
  const stakeholder = result.by?.stakeholder;
  return {
    status: action?.status === "approved" || action?.status === "rejected" ? action.status : "proposed",
    reason: result.reason ?? null,
    decidedBy: action?.approvedBy ?? (stakeholder ? `${STAKEHOLDER_LABEL[stakeholder.role ?? ""] ?? "Stakeholder"} (${stakeholder.email})` : null),
    decidedAt: action?.executedAt?.toISOString() ?? null,
    byLink: ctx.stakeholder !== null,
  };
}

/** Approve or reject in the app. Agents and admins who can see the task. */
export async function decideApproval(actor: Actor, input: z.input<typeof DecideApprovalInput>): Promise<{ number: number }> {
  const data = parseInput(DecideApprovalInput, input);
  if (actor.type !== "user" || (actor.role !== "agent" && actor.role !== "admin")) throw new Forbidden("Only agents can decide approvals.");
  const now = new Date();
  await getDb().transaction(async (tx) => {
    const ctx = await loadTaskContext(tx, { number: data.number }, true);
    if (!ctx) throw new NotFound("Ticket not found");
    await assertTicketVisible(actor, { id: ctx.task.id, teamId: ctx.task.teamId, assigneeId: ctx.task.assigneeId, confidential: ctx.task.confidential }, tx);
    if (!ctx.step?.isApproval) throw new NotFound("This task isn't an approval.");
    if (!workable(ctx)) throw new Conflict(ctx.task.blocked ? "This approval waits on an earlier task." : "This approval can't be decided now.");
    const [me] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actor.id!));
    await decideInTx(tx, actor, ctx, data.decision, data.reason || null, { label: me?.name ?? "an agent", meta: {} }, now);
  });
  return { number: data.number };
}

// ---------------------------------------------------------------------------
// The public task page (/t/<secret>)

export type TaskLinkView =
  | {
      state: "open";
      title: string;
      instructionsHtml: string;
      dueAt: string | null;
      timeZone: string;
      isApproval: boolean;
      helpdesk: string;
      stakeholderName: string | null;
    }
  | { state: "invalid" };

/** A link that may be used now: known, not used, revoked or expired, for a workable task. */
async function liveLink(tx: DbOrTx, secret: string, now: Date, lock: boolean) {
  if (!looksLikeLinkSecret(secret)) return null;
  const query = tx.select().from(runbookTaskTokens).where(eq(runbookTaskTokens.tokenHash, hashLinkSecret(secret)));
  const [token] = lock ? await query.for("update") : await query;
  if (!token || token.usedAt || token.revokedAt || token.expiresAt <= now) return null;
  const ctx = await loadTaskContext(tx, { id: token.ticketId }, lock);
  if (!ctx || !workable(ctx) || ctx.step?.ownerKind !== "stakeholder") return null;
  return { token, ctx };
}

/**
 * What the page shows: the task's title, instructions and due date, and
 * nothing else about the ticket. Opening the page records nothing (mail
 * scanners open links on their own); using it does.
 */
export async function taskForLink(secret: string, now = new Date()): Promise<TaskLinkView> {
  const db = getDb();
  const link = await liveLink(db, secret, now, false);
  if (!link) return { state: "invalid" };
  const { ctx, token } = link;
  const { getSupportSender } = await import("./messages");
  const sender = await getSupportSender(db);
  return {
    state: "open",
    title: ctx.task.subject,
    instructionsHtml: renderMarkdown(ctx.step?.bodyMd ?? ""),
    dueAt: ctx.task.dueAt?.toISOString() ?? null,
    timeZone: ctx.runbook.timezone ?? (await runbookCalendar(db)).timezone,
    isApproval: ctx.step?.isApproval ?? false,
    helpdesk: sender.name,
    stakeholderName: ctx.stakeholder?.email === token.stakeholderEmail ? (ctx.stakeholder?.name ?? null) : null,
  };
}

export const CompleteTaskLinkInput = z
  .object({
    secret: z.string().max(200),
    action: z.enum(["done", "approved", "rejected"]),
    note: z.string().trim().max(4000).optional(),
  })
  .refine((v) => v.action !== "rejected" || (v.note ?? "").length > 0, { message: "Say why you're rejecting it.", path: ["note"] });

export type CompleteTaskLinkResult = { ok: true; action: "done" | "approved" | "rejected"; runbookTicketId: string; taskId: string } | { ok: false };

/**
 * "Mark done" (with an optional note), or Approve / Reject (a reason is
 * required to reject) from the public page. Acts as the system, with the
 * stakeholder recorded on every event. The link works once.
 */
export async function completeTaskLink(input: z.input<typeof CompleteTaskLinkInput>, now = new Date()): Promise<CompleteTaskLinkResult> {
  const data = parseInput(CompleteTaskLinkInput, input);
  return getDb().transaction(async (tx) => {
    const link = await liveLink(tx, data.secret, now, true);
    if (!link) return { ok: false } as const;
    const { token, ctx } = link;
    const isApproval = ctx.step?.isApproval ?? false;
    // An approval needs a decision; a plain task can only be marked done.
    if (isApproval === (data.action === "done")) return { ok: false } as const;

    const actor = systemActor();
    const role = ctx.stakeholder?.role ?? "stakeholder";
    const stakeholder = { role, email: token.stakeholderEmail, ...(ctx.stakeholder?.name ? { name: ctx.stakeholder.name } : {}) };
    const label = `${STAKEHOLDER_LABEL[role] ?? "Stakeholder"} (${token.stakeholderEmail})`;

    await tx.update(runbookTaskTokens).set({ usedAt: now, updatedAt: now }).where(eq(runbookTaskTokens.id, token.id));
    await writeTicketEvent(tx, actor, { ticketId: ctx.task.id, type: "task_link_used", meta: { tokenId: token.id, action: data.action, stakeholder } });

    // A plain task's note, kept on the task as an internal note (untrusted
    // text: stored and shown as plain text). A rejection's reason goes on
    // the decision instead.
    if (data.note && data.action === "done") {
      const [note] = await tx
        .insert(messages)
        .values({
          ticketId: ctx.task.id,
          channel: "email",
          direction: "in",
          visibility: "internal",
          authorType: "system",
          fromAddress: token.stakeholderEmail,
          bodyText: `${label} marked this done and wrote:\n\n${data.note}`,
        })
        .returning({ id: messages.id });
      await writeTicketEvent(tx, actor, {
        ticketId: ctx.task.id,
        type: "message_added",
        meta: { via: "task_link", messageId: note.id, direction: "in", visibility: "internal", authorType: "system" },
      });
    }

    if (data.action === "done") {
      await completeTask(tx, actor, ctx.task.id, { meta: { stakeholder } });
    } else {
      await decideInTx(tx, actor, ctx, data.action, data.note || null, { label, meta: { stakeholder } }, now);
    }
    return { ok: true, action: data.action, runbookTicketId: ctx.runbook.ticketId, taskId: ctx.task.id } as const;
  });
}

// ---------------------------------------------------------------------------
// The link email (job: runbook.task_link.send)

export type TaskLinkEmail = { to: { address: string; name?: string }; subject: string; text: string; messageIdLocal: string } | null;

/** Builds the email for one link row, or null when it should no longer be sent. */
export async function taskLinkEmail(tokenId: string, baseUrl: string, now = new Date()): Promise<TaskLinkEmail> {
  const db = getDb();
  const [token] = await db.select().from(runbookTaskTokens).where(eq(runbookTaskTokens.id, tokenId));
  if (!token || token.usedAt || token.revokedAt || token.expiresAt <= now) return null;
  const ctx = await loadTaskContext(db, { id: token.ticketId });
  if (!ctx || !workable(ctx)) return null;
  const { secret: appSecret } = await getAppSecret();
  // The secret exists only here and in the email; never log it.
  const url = `${baseUrl}/t/${linkSecret(token.id, appSecret)}`;
  const timeZone = ctx.runbook.timezone ?? (await runbookCalendar(db)).timezone;
  const { getSupportSender } = await import("./messages");
  const sender = await getSupportSender(db);
  const isApproval = ctx.step?.isApproval ?? false;
  const name = ctx.stakeholder?.email === token.stakeholderEmail ? ctx.stakeholder?.name : null;
  const lines = [
    name ? `Hi ${name},` : "Hi,",
    "",
    isApproval
      ? `${sender.name} needs your approval for one step of an ${ctx.runbook.kind}:`
      : `${sender.name} asks you to do one step of an ${ctx.runbook.kind}:`,
    "",
    ctx.task.subject,
    ...(ctx.task.dueAt ? [`Due ${formatDue(ctx.task.dueAt, timeZone)}`] : []),
    "",
    `${isApproval ? "Approve or reject it" : "See what to do and mark it done"} here (no account needed):`,
    url,
    "",
    "--",
    `This link is for you only and works for this one step. It stops working once the step is done, or after 30 days.`,
  ];
  return {
    to: { address: token.stakeholderEmail, ...(name ? { name } : {}) },
    subject: `${isApproval ? "Approval needed" : "A step for you"}: ${ctx.task.subject}`,
    text: lines.join("\n"),
    messageIdLocal: `runbook-link-${token.id}`,
  };
}

/** "Tue 12 Jan 2027, 17:00" in the runbook's time zone. */
export function formatDue(dueAt: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(dueAt);
}
