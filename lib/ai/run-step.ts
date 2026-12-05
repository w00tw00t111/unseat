// One AI step on its own, for the workflow action "Run an AI step".
//
// It reuses the pipeline's steps (pipeline.ts), with the same guard and
// bookkeeping: skipped without a provider, "busy" while another run holds
// the ticket, an ai_runs row and an ai_step event per step. Rule 8 holds
// exactly as in the pipeline:
//   - triage sets only category, priority and AI-fillable custom fields;
//   - summarize only updates the ticket's summary;
//   - draft writes an internal draft and never sends anything.
// The AI writes as aiActor(); the actor who asked (usually a workflow) is
// checked for permission and recorded on the step's event.
//
// Pass an eventKey (e.g. the workflow run's event id) to make it safe to call
// twice: the second call finds the finished step and does nothing.

import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import type { PipelineDeps } from "./pipeline";
import { PipelineRun } from "./pipeline";

export const RUN_AI_STEPS = ["triage", "summarize", "draft"] as const;
export type RunAiStepName = (typeof RUN_AI_STEPS)[number];

export type RunAiStepInput = {
  ticketId: string;
  step: RunAiStepName;
  /** Who asked: checked for permission and recorded. The AI itself writes as aiActor(). */
  actor: Actor;
  /** Makes the call idempotent: the same key and step never run twice. */
  eventKey?: string;
};

export type RunAiStepResult = {
  /** "skipped": no AI provider, or the ticket doesn't exist. "busy": the AI is already working this ticket. */
  status: "done" | "skipped" | "busy";
  step: RunAiStepName;
  /** Field keys the step changed (triage only), e.g. ["category", "custom.device_type"]. */
  changedFields: string[];
  /** True when this eventKey had already run this step, so nothing ran now. */
  alreadyDone: boolean;
  /**
   * When the step started (ISO), also for a repeat: changes written from then
   * on are the step's, so a caller can rebuild them from ticket_events.
   */
  startedAt?: string;
};

// The ai_runs / ai_step name of each step (summarize is "summary" in the pipeline).
const RECORDED_AS = { triage: "triage", summarize: "summary", draft: "draft" } as const;

export async function runAiStep(input: RunAiStepInput): Promise<RunAiStepResult> {
  checkPermission(input);
  // Loaded lazily so unit tests of runAiStepWith never import the database.
  const { pipelineDeps } = await import("./pipeline-deps");
  return runAiStepWith(pipelineDeps(), input);
}

function checkPermission(input: RunAiStepInput) {
  assertCan(input.actor, input.step === "draft" ? "ticket.note" : "ticket.update");
}

export async function runAiStepWith(deps: PipelineDeps, input: RunAiStepInput): Promise<RunAiStepResult> {
  checkPermission(input);
  const { ticketId, step } = input;
  const result = (status: RunAiStepResult["status"], changedFields: string[] = [], alreadyDone = false, startedAt?: string): RunAiStepResult => ({
    status,
    step,
    changedFields,
    alreadyDone,
    ...(startedAt ? { startedAt } : {}),
  });

  const ai = await deps.resolveModel();
  // No key: nothing to do. ai_state is left alone, so a ticket the pipeline
  // never saw isn't marked "skipped" just because a workflow asked.
  if (!ai) return result("skipped");

  // The idempotency key takes the place of the pipeline's message id.
  const key = input.eventKey ? `step:${step}:${input.eventKey}` : `step:${step}:${crypto.randomUUID()}`;
  const recorded = RECORDED_AS[step];
  if (input.eventKey) {
    const done = await deps.findCompletedStep(ticketId, key, recorded);
    if (done) return result("done", (done.changedFields as string[] | undefined) ?? [], true, done.startedAt as string | undefined);
  }

  const claim = await deps.claim(ticketId);
  if (claim.outcome !== "claimed") return result(claim.outcome === "busy" ? "busy" : "skipped");

  // Every ai_step event from this run says who asked for it, and when it
  // started, by the database's clock (the one ticket_events use), so a
  // cascade rebuilt "since startedAt" never misses the step's own changes.
  const startedAt = (await deps.databaseNow()).toISOString();
  const started = Date.parse(startedAt);
  const requestedBy = { type: input.actor.type, id: input.actor.id };
  const recordingDeps: PipelineDeps = {
    ...deps,
    recordRun: (id, messageId, run) =>
      deps.recordRun(id, messageId, { ...run, meta: { ...run.meta, requestedBy, via: "run_ai_step", startedAt } }),
  };
  const run = new PipelineRun(recordingDeps, ai, claim.ticket, key, started);
  try {
    if (step === "triage") {
      await run.triage();
    } else if (step === "summarize") {
      await run.summary();
    } else {
      const triage = await deps.currentTriage(claim.ticket.number);
      const articles = await run.kbSearch(claim.ticket.subject);
      await run.handoffDraft(triage, articles);
    }
    return result("done", [...new Set(run.changedFields)], false, startedAt);
  } finally {
    // Back to whatever the pipeline had set: one step doesn't finish the pipeline.
    await deps.release(ticketId, claim.ticket.previousState ?? "none").catch(() => {});
  }
}
