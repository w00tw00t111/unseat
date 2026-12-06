// The background job a runbook queues when something happens to it.
//
// The runbook service only records facts (in the same transaction as the
// change); the job turns them into emails, task links and approvals
// afterwards, like every other background step (Rule 5: from `jobs`, retried
// by the sweep). lib/services/intake.ts runs the job; lib/runbooks/notify.ts
// does the work.

import { z } from "zod";

export const RUNBOOK_EVENT_JOB = "runbook.event";

/** One stakeholder's emailed task link. Declared here, not in the service, so the job runner can list it without an import cycle. */
export const TASK_LINK_JOB = "runbook.task_link.send";

export const RUNBOOK_JOB_EVENTS = [
  // Every task that can start right away.
  "started",
  // One task that was waiting can start now.
  "task_unblocked",
  "completed",
  "cancelled",
] as const;
export type RunbookJobEvent = (typeof RUNBOOK_JOB_EVENTS)[number];

export const RunbookEventJobPayload = z.object({
  event: z.enum(RUNBOOK_JOB_EVENTS),
  runbookId: z.string().uuid(),
  /**
   * The ticket whose change queued this (the runbook ticket, or the task that
   * was just closed), so the request that made the change runs it straight away.
   */
  ticketId: z.string().uuid(),
  /** The task ticket, for task_unblocked. */
  taskId: z.string().uuid().optional(),
});
export type RunbookEventJobPayload = z.infer<typeof RunbookEventJobPayload>;

/** Same event, same job: queuing twice (a retried transaction) does nothing. */
export function runbookEventKey(payload: RunbookEventJobPayload): string {
  return `${RUNBOOK_EVENT_JOB}:${payload.event}:${payload.runbookId}:${payload.taskId ?? "-"}`;
}
