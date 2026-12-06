// The background half of a runbook: emails, task links and approvals.
//
// lib/services/runbooks.ts records what happened in the same transaction as
// the change and queues a `runbook.event` job; the inbox job runner
// (lib/services/intake.ts) calls runRunbookEventJob for it, and
// runTaskLinkJob for each stakeholder link email. Both are safe to run twice:
// every step underneath checks what was already done.

import { and, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { getEmailAdapter } from "@/lib/adapters/email";
import { publicBaseUrl } from "@/lib/auth/base-url";
import { getDb } from "@/lib/db/client";
import { jobs, runbookTemplates, runbooks, tickets } from "@/lib/db/schema";
import { kickSweep } from "@/lib/internal/sweep-kick";
import { RunbookEventJobPayload } from "./jobs";

/** One runbook event: started, task_unblocked, completed or cancelled. */
export async function runRunbookEventJob(payload: unknown): Promise<"done"> {
  const event = RunbookEventJobPayload.parse(payload);
  const { prepareTask, revokeLinks, runbookTaskIds } = await import("@/lib/services/runbook-tasks");
  const { runTicketJobs } = await import("@/lib/services/intake");
  const db = getDb();

  if (event.event === "cancelled" || event.event === "completed") {
    // Links for a finished runbook must stop working (done tasks already refuse them).
    await revokeLinks(db, await runbookTaskIds(db, event.runbookId));
    return "done";
  }

  const taskIds = event.event === "task_unblocked" ? (event.taskId ? [event.taskId] : []) : await workableTaskIds(event.runbookId);
  for (const taskId of taskIds) {
    await db.transaction((tx) => prepareTask(tx, taskId));
  }
  // Send what that queued now (owner emails and links are jobs on each task),
  // rather than at the next sweep.
  for (const taskId of taskIds) await runTicketJobs(taskId);

  // Urgent kick (an urgent offboarding, say): call the sweep now through the
  // rate-limited trigger rather than wait up to 15 minutes, so a send that
  // failed above is retried and links held until a cut-off go out on time.
  if (event.event === "started" && (await needsKick(event.runbookId, taskIds))) await kickSweep();
  return "done";
}

/** Tasks that can be worked on now. */
async function workableTaskIds(runbookId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ id: tickets.id })
    .from(tickets)
    .where(and(eq(tickets.runbookId, runbookId), isNotNull(tickets.taskKey), eq(tickets.blocked, false), notInArray(tickets.status, ["resolved", "closed"])))
    .orderBy(tickets.number);
  return rows.map((r) => r.id);
}

/**
 * Whether to call the sweep straight away: always for an urgent runbook (its
 * template is confidential by default, or named "urgent"), and for any other
 * when something is still unsent after the inline sends above and a task is
 * due within the hour.
 */
export async function needsKick(runbookId: string, taskIds: string[]): Promise<boolean> {
  const db = getDb();
  const [runbook] = await db
    .select({ confidential: runbookTemplates.confidentialDefault, name: runbookTemplates.name })
    .from(runbooks)
    .leftJoin(runbookTemplates, eq(runbookTemplates.id, runbooks.templateId))
    .where(eq(runbooks.id, runbookId));
  if (runbook?.confidential || /urgent/i.test(runbook?.name ?? "")) return true;
  if (taskIds.length === 0) return false;
  // Jobs carry their task in payload.ticketId.
  const [unsent] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.status, "pending"), inArray(sql<string>`${jobs.payload}->>'ticketId'`, taskIds)))
    .limit(1);
  if (!unsent) return false;
  const soon = new Date(Date.now() + 60 * 60 * 1000);
  const due = await db.select({ dueAt: tickets.dueAt }).from(tickets).where(inArray(tickets.id, taskIds));
  return due.some((t) => t.dueAt !== null && t.dueAt <= soon);
}

/** Email one stakeholder their task link (job: runbook.task_link.send). */
export async function runTaskLinkJob(payload: unknown): Promise<"done"> {
  const { TaskLinkJobPayload, taskLinkEmail } = await import("@/lib/services/runbook-tasks");
  const { getSupportSender } = await import("@/lib/services/messages");
  const { tokenId } = TaskLinkJobPayload.parse(payload);
  const baseUrl = publicBaseUrl() ?? "http://localhost:3000";
  const email = await taskLinkEmail(tokenId, baseUrl);
  // Used, revoked, expired, or the task is done: nothing to send.
  if (!email) return "done";
  const sender = await getSupportSender();
  await getEmailAdapter().send({
    from: { address: sender.address, name: sender.name },
    to: [email.to],
    subject: email.subject,
    text: email.text,
    // Fixed per link, so a retried job is the same email to the provider.
    messageId: `<${email.messageIdLocal}@${sender.domain}>`,
    autoSubmitted: "auto-generated",
  });
  return "done";
}
