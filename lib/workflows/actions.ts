// The "Then" part of a rule: what each action does to the ticket.
//
// Every action goes through the tickets service as the workflow actor, so
// permissions (lib/auth/can.ts), ticket_events, SLA recompute and email
// queueing all happen exactly as when a person makes the same change.
// Rule 8: a workflow only ever touches the ticket that triggered it.
//
// Actions run inside the engine's transaction (ctx.db). Nothing here talks
// to the outside world directly: replies and AI steps are queued as jobs and
// only go out after the rule commits.

import { enqueueAiStep } from "@/lib/ai/step-job";
import type { Actor } from "@/lib/auth/actor";
import { AppError } from "@/lib/errors";
import { allowAutomaticReply, getSupportSender, type DbOrTx } from "@/lib/services/messages";
import { isRunbookTask } from "@/lib/services/runbooks";
import * as tickets from "@/lib/services/tickets";
import type { WorkflowAction } from "./rule";
import { renderTemplate, type TemplateContext } from "./template";

export type ActionContext = {
  actor: Actor;
  db: DbOrTx;
  workflowId: string;
  /** Depth of this workflow run (an AI step's field changes run one deeper). */
  depth: number;
  /** The triggering event (or this run's id); keeps queued AI steps unique. */
  eventKey: string;
  number: number;
  ticketId: string;
  tags: string[];
  template: TemplateContext;
};

/** An action that can't be done as configured: logged on the run, the rule carries on. */
export class ActionNotPossible extends AppError {
  constructor(message: string) {
    super("ActionNotPossible", 422, message);
  }
}

/** Runs one action. Returns a short description for the timeline; throws on failure. */
export async function applyAction(action: WorkflowAction, ctx: ActionContext, index: number): Promise<string> {
  switch (action.type) {
    case "set_field": {
      if (action.field.startsWith("custom.")) {
        const key = action.field.slice("custom.".length);
        await tickets.update(ctx.actor, { number: ctx.number, custom: { [key]: action.value } }, ctx.db);
      } else if (action.field === "status" || action.field === "priority") {
        await tickets.update(ctx.actor, { number: ctx.number, [action.field]: action.value as never }, ctx.db);
      } else if (action.field === "team") {
        // "Assign to department". The tickets service refuses an archived or missing one.
        await tickets.update(ctx.actor, { number: ctx.number, teamId: String(action.value) }, ctx.db);
      } else if (action.field === "category") {
        await tickets.update(ctx.actor, { number: ctx.number, category: action.value === null ? null : String(action.value) }, ctx.db);
      } else {
        throw new ActionNotPossible(`"${action.field}" can't be set by a workflow`);
      }
      return `${action.field} → ${Array.isArray(action.value) ? action.value.join(", ") : String(action.value ?? "empty")}`;
    }
    case "assign":
      await tickets.update(ctx.actor, { number: ctx.number, assigneeId: action.agent_id }, ctx.db);
      return "assigned";
    case "add_tag": {
      const tag = action.tag.trim();
      if (ctx.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return `tag "${tag}" already there`;
      await tickets.update(ctx.actor, { number: ctx.number, tags: [...ctx.tags, tag] }, ctx.db);
      ctx.tags = [...ctx.tags, tag];
      return `tag "${tag}"`;
    }
    case "add_note":
      await tickets.addNote(ctx.actor, { number: ctx.number, bodyText: renderTemplate(action.body, ctx.template) }, ctx.db);
      return "note added";
    case "send_reply_template": {
      // Runbook tasks never email their requester (tickets.reply refuses);
      // skipping here keeps the rest of the rule running, as with loop protection.
      if (await isRunbookTask(ctx.db, ctx.ticketId)) return "reply skipped: runbook tasks never email anyone";
      // Loop protection: an automatic email to a mail robot can start two
      // systems answering each other forever. Skipping is logged on the run.
      const guard = await allowAutomaticReply(ctx.db, await getSupportSender(ctx.db), ctx.template.requester.email);
      if (!guard.ok) return `reply skipped: ${guard.reason}`;
      // Queued as an email job by the tickets service, never sent inline.
      await tickets.reply(ctx.actor, { number: ctx.number, bodyText: renderTemplate(action.body, ctx.template) }, ctx.db);
      return "reply queued";
    }
    case "run_ai_step": {
      // Never call the model here: it would hold this transaction's locks for
      // seconds. A job runs the step after commit, and retries if the AI is
      // busy with the ticket.
      const queued = await enqueueAiStep(ctx.db, {
        ticketId: ctx.ticketId,
        step: action.step,
        eventKey: `${ctx.eventKey}:${ctx.workflowId}:${index}`,
        requestedBy: { type: "workflow", id: ctx.workflowId },
        depth: ctx.depth,
      });
      return queued ? `${action.step} queued` : `${action.step} already queued`;
    }
  }
}
