// Workflow engine: runs the admin's rules when something happens to a ticket.
//
// Callers: intake (ticket.created, reply.received, and field.changed after
// the AI step), the `workflows.run` job queued when a person edits a ticket
// (ticket.updated, field.changed), and the sweep (sla.warning, sla.breached).
//
// How a run works (prod Section 13):
// 1. Enabled rules for the trigger, in position order.
// 2. Each rule is checked against the ticket as it is *now*, so a rule sees
//    what earlier rules changed.
// 3. A matching rule's actions run as that workflow (lib/workflows/actions.ts),
//    all in one transaction with the rule's run row. An action that can't be
//    done (a typed service error, e.g. the assignee is no longer staff) is
//    logged and the others carry on. Anything unexpected (the database went
//    away) rolls the whole rule back, run row included, and is rethrown, so
//    the job that called us retries it later.
// 4. Every checked rule gets a workflow_runs row; a match also gets a
//    "workflow ran" entry in the ticket's timeline.
// 5. stop_processing ends the run after that rule.
// 6. Fields the rules changed fire field.changed, one level deeper. Depth
//    stops at 3, and a rule never fires on its own changes.
//
// Safe to call twice: with an eventKey, a rule that already ran for that
// event is skipped (a unique index on workflow_runs). Because the run row
// commits together with the rule's changes, a rule runs exactly once per event.

import { z } from "zod";
import { workflowActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db/client";
import { AppError, ValidationFailed } from "@/lib/errors";
import { WORKFLOW_TRIGGERS } from "@/lib/db/schema/enums";
import { lockTicketForUpdate } from "@/lib/services/ticket-lock";
import * as service from "@/lib/services/workflows";
import { applyAction, type ActionContext } from "./actions";
import { evaluateConditions, WATCH_ONLY_FIELDS, type FieldChanges, type TicketFacts } from "./conditions";
import type { WorkflowTrigger } from "./rule";
import { mergeTemplateValues } from "./template";

export type { WorkflowTrigger } from "./rule";

/** Workflow-caused changes stop cascading at this depth. */
export const MAX_WORKFLOW_DEPTH = 3;

/** The jobs-table type for a queued run (see runWorkflowJob). */
export const WORKFLOW_RUN_JOB = "workflows.run";

export type RunWorkflowsInput = {
  ticketId: string;
  trigger: WorkflowTrigger;
  /** How many workflow runs led here; nothing runs at MAX_WORKFLOW_DEPTH. */
  depth: number;
  /** What the triggering update changed (for "changed to"). */
  changes?: FieldChanges;
  /** When changes aren't known: rebuild them from the ticket's events since this moment. */
  since?: Date;
  /** Identifies the triggering event; the same key never runs a rule twice. */
  eventKey?: string;
  /** Rules that caused this run (never retrigger themselves). */
  skipWorkflowIds?: string[];
  /** ticket.merged only: the numbers of the tickets this merge brought in, for {{merge.*}}. */
  merge?: { secondaryNumbers: number[] };
};

export type RunWorkflowsResult = {
  /** Fields the workflows changed (cascades are already handled here). */
  changedFields: string[];
};

/** A short reason for the run's log, including validation details. */
function failureReason(err: AppError): string {
  if (err instanceof ValidationFailed) {
    const details = Object.values(err.issues).join(" ");
    return details ? `${err.message}: ${details}` : err.message;
  }
  return err.message;
}

/** Field-by-field difference between two snapshots of a ticket. */
function diffFacts(before: TicketFacts, after: TicketFacts): FieldChanges {
  const changes: FieldChanges = {};
  const fields = new Set([...Object.keys(before.values), ...Object.keys(after.values)]);
  for (const field of fields) {
    // Every action moves "last updated"; that alone isn't a change for other rules to react to.
    if (WATCH_ONLY_FIELDS.has(field)) continue;
    const from = before.values[field] ?? null;
    const to = after.values[field] ?? null;
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[field] = { from, to };
  }
  return changes;
}

export async function runWorkflows(input: RunWorkflowsInput): Promise<RunWorkflowsResult> {
  const { ticketId, trigger, depth } = input;
  if (depth >= MAX_WORKFLOW_DEPTH) return { changedFields: [] };

  const skip = new Set(input.skipWorkflowIds ?? []);
  const rules = (await service.enabledRulesFor(trigger)).filter((rule) => !skip.has(rule.id));
  if (rules.length === 0) return { changedFields: [] };
  // A merged ticket is a closed duplicate that points at another ticket, so
  // no rule runs on it: changes a merge makes to it don't fire field.changed,
  // and anything else would act on the wrong ticket.
  if (await service.isMergedTicket(ticketId)) return { changedFields: [] };

  const changes = input.changes ?? (input.since ? await service.changesSince(ticketId, input.since) : undefined);
  const changedByRules: FieldChanges = {};
  const rulesThatChanged = new Set<string>();

  for (const rule of rules) {
    const before = await service.loadTicketFacts(ticketId);
    const matched = evaluateConditions(rule.conditions, before, changes);
    const claim = { workflowId: rule.id, ticketId, trigger, depth, matched, eventKey: input.eventKey ?? null };

    if (!matched) {
      await service.claimRun(getDb(), claim);
      continue;
    }

    // Claim, actions and the timeline entry commit together. The claim comes
    // first: a second call for the same event waits on it, then skips.
    const ran = await getDb().transaction(async (tx) => {
      // Lock the ticket before the claim row (which points at it) is
      // inserted: an email reply landing on the same ticket then waits its
      // turn instead of deadlocking with these actions (lib/services/ticket-lock.ts).
      await lockTicketForUpdate(tx, { id: ticketId });
      const runId = await service.claimRun(tx, claim);
      if (!runId) return false; // this event already ran this rule
      const context = await service.loadRunContext(ticketId, tx);
      if (input.merge) context.template.merge = mergeTemplateValues(input.merge.secondaryNumbers);
      const actionContext: ActionContext = {
        actor: workflowActor(rule.id),
        db: tx,
        workflowId: rule.id,
        depth,
        eventKey: input.eventKey ?? runId,
        ticketId,
        ...context,
      };
      const applied: service.AppliedAction[] = [];
      for (const [index, action] of rule.actions.entries()) {
        try {
          // A savepoint per action: a failed action leaves nothing behind.
          // (Same context object each time, so tags an earlier action added carry over.)
          const detail = await tx.transaction((savepoint) => {
            actionContext.db = savepoint;
            return applyAction(action, actionContext, index);
          });
          applied.push({ type: action.type, ok: true, detail });
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          applied.push({ type: action.type, ok: false, error: failureReason(err) });
        }
      }
      await service.finishRun(tx, { id: runId, workflowId: rule.id, name: rule.name, ticketId, trigger, depth, applied });
      return true;
    });
    if (!ran) continue;

    const ruleChanges = diffFacts(before, await service.loadTicketFacts(ticketId));
    if (Object.keys(ruleChanges).length) {
      rulesThatChanged.add(rule.id);
      for (const [field, change] of Object.entries(ruleChanges)) {
        changedByRules[field] = { from: field in changedByRules ? changedByRules[field].from : change.from, to: change.to };
      }
    }
    if (rule.stopProcessing) break;
  }

  if (Object.keys(changedByRules).length) {
    await runWorkflows({
      ticketId,
      trigger: "field.changed",
      depth: depth + 1,
      changes: changedByRules,
      eventKey: input.eventKey ? `${input.eventKey}:depth${depth + 1}` : undefined,
      skipWorkflowIds: [...skip, ...rulesThatChanged],
    });
  }
  return { changedFields: Object.keys(changedByRules) };
}

const ChangeSchema = z.object({ from: z.unknown(), to: z.unknown() });

/** Payload of a queued `workflows.run` job. */
export const WorkflowRunJobPayload = z.object({
  ticketId: z.string().uuid(),
  trigger: z.enum(WORKFLOW_TRIGGERS),
  depth: z.number().int().min(0).default(0),
  changes: z.record(z.string(), ChangeSchema).optional(),
  eventKey: z.string().max(200).optional(),
  merge: z.object({ secondaryNumbers: z.array(z.number().int().positive()).max(100) }).optional(),
});

/** Job handler for `workflows.run` (lib/services/jobs.ts). */
export async function runWorkflowJob(payload: unknown): Promise<void> {
  const job = WorkflowRunJobPayload.parse(payload);
  await runWorkflows({
    ticketId: job.ticketId,
    trigger: job.trigger,
    depth: job.depth,
    changes: job.changes as FieldChanges | undefined,
    eventKey: job.eventKey,
    merge: job.merge,
  });
}
