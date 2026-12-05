// "Run an AI step" from a workflow, as a background job.
//
// Workflows never call the model inline: a rule's claim and actions run in
// one database transaction, and a model call there would hold row locks for
// seconds. Worse, if the AI were busy with the ticket, the step would be lost,
// because a rule never runs twice for the same event. So the workflow action
// only queues a job (enqueueAiStep, inside its transaction), and the job
// runner calls runAiStepJob later, retrying while the AI is busy.
//
// Fields a queued triage changes fire field.changed workflows one level
// deeper, like the pipeline's (the engine's depth cap and its "a rule never
// retriggers itself" guard apply).

import { z } from "zod";
import { workflowActor } from "@/lib/auth/actor";
import { jobs } from "@/lib/db/schema";
import type { DbOrTx } from "@/lib/services/messages";
import { RUN_AI_STEPS, runAiStep, type RunAiStepResult } from "./run-step";

export const AI_STEP_JOB = "ai.step";

export const AiStepJobPayload = z.object({
  ticketId: z.string().uuid(),
  step: z.enum(RUN_AI_STEPS),
  /** The workflow event that asked (also the step's idempotency key). */
  eventKey: z.string().min(1).max(300),
  /** Only workflows queue AI steps today; the job runs as that workflow. */
  requestedBy: z.object({ type: z.literal("workflow"), id: z.string().uuid() }),
  /** The depth of the workflow run that queued it; changes fire workflows at depth + 1. */
  depth: z.number().int().min(0).max(10),
});
export type AiStepJobPayload = z.infer<typeof AiStepJobPayload>;

/**
 * Queue one AI step inside the caller's transaction. Queuing the same
 * ticket, step and event twice adds one job (the idempotency key is unique).
 * Returns true if a new job was queued.
 */
export async function enqueueAiStep(tx: DbOrTx, input: AiStepJobPayload): Promise<boolean> {
  const payload = AiStepJobPayload.parse(input);
  const inserted = await tx
    .insert(jobs)
    .values({
      type: AI_STEP_JOB,
      // ticketId at the top level lets runTicketJobs pick the job up after a reply.
      payload,
      idempotencyKey: `ai-step:${payload.ticketId}:${payload.step}:${payload.eventKey}`,
    })
    .onConflictDoNothing({ target: jobs.idempotencyKey })
    .returning({ id: jobs.id });
  return inserted.length > 0;
}

/**
 * Job handler for "ai.step". "done" and "skipped" (no AI provider, ticket
 * gone) complete the job. "busy" (the AI is working the ticket) asks the
 * runner to try again in a minute; a busy ticket isn't a failure, so it
 * doesn't use up the job's attempts. Running the same job twice is safe:
 * runAiStep and the workflow runs are both idempotent per event key.
 */
export async function runAiStepJob(payload: unknown): Promise<"done" | "busy"> {
  const data = AiStepJobPayload.parse(payload);
  const result: RunAiStepResult = await runAiStep({
    ticketId: data.ticketId,
    step: data.step,
    actor: workflowActor(data.requestedBy.id),
    eventKey: data.eventKey,
  });
  if (result.status === "busy") return "busy";

  // Fire field.changed for what the step changed. This also runs on a repeat
  // of a finished step (alreadyDone), so a job that failed after the step but
  // before the workflows still fires them; rules that already ran for this
  // event are skipped by the engine (same eventKey).
  if (result.status === "done" && result.changedFields.length > 0 && result.startedAt) {
    // Loaded on demand: the workflow engine's actions queue this job.
    const { runWorkflows } = await import("@/lib/workflows/engine");
    await runWorkflows({
      ticketId: data.ticketId,
      trigger: "field.changed",
      depth: data.depth + 1,
      // Rebuilt from ticket_events written since the step started.
      since: new Date(result.startedAt),
      eventKey: `ai-step:${data.eventKey}`,
      // The rule that asked for the step doesn't fire on what the step changed.
      skipWorkflowIds: [data.requestedBy.id],
    });
  }
  return "done";
}
