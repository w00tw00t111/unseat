// The shape of a whole workflow rule: When (trigger) / If (conditions) /
// Then (actions). The service validates saves with these schemas and the
// engine parses stored rules with the same ones, so the builder, the API and
// the engine can never disagree about what a rule means (prod Section 13).
//
// Pure: no database. Checks that need the database (does this agent still
// exist?) happen in lib/services/workflows.ts.

import { z } from "zod";
import { TICKET_PRIORITIES, TICKET_STATUSES, WORKFLOW_TRIGGERS } from "@/lib/db/schema/enums";
import { valueSchema, type FieldDefForSchema } from "@/lib/fields/schema";
import { ConditionsSchema, type ConditionIssue } from "./conditions";

export type WorkflowTrigger = (typeof WORKFLOW_TRIGGERS)[number];

/** Plain-English names for the "When" picker. */
export const TRIGGER_LABELS: Record<WorkflowTrigger, string> = {
  "ticket.created": "A ticket is created",
  "ticket.updated": "A ticket is updated",
  "field.changed": "A field changes",
  "reply.received": "The requester replies",
  "sla.warning": "An SLA is about to breach",
  "sla.breached": "An SLA is breached",
  "runbook.started": "A runbook starts",
  "runbook.task_completed": "A runbook task is done",
  "runbook.task_overdue": "A runbook task is overdue",
  "runbook.ready": "An onboarding is ready for Day 1",
  "runbook.at_risk": "An onboarding is at risk for Day 1",
  "runbook.completed": "A runbook is complete",
  "ticket.merged": "Other tickets are merged into this one",
};

/** What a run_ai_step action can ask the AI to do. */
export const AI_STEPS = ["triage", "summarize", "draft"] as const;
export type AiStep = (typeof AI_STEPS)[number];

/** Built-in fields a set_field action may change (assignee and tags have their own actions). */
export const SETTABLE_BUILTINS = ["status", "priority", "category", "team"] as const;

const FieldValue = z.union([z.string().max(500), z.number(), z.boolean(), z.null(), z.array(z.string().max(200)).max(100)]);
const TemplateBody = z.string().trim().min(1, "Write the message.").max(10_000);

export const ActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("set_field"),
    /** "status", "priority", "category", "team" (a department id) or "custom.<key>". */
    field: z.string().trim().min(1).max(100),
    value: FieldValue,
  }),
  z.strictObject({ type: z.literal("assign"), agent_id: z.string().uuid("Choose a person.") }),
  z.strictObject({ type: z.literal("add_tag"), tag: z.string().trim().min(1, "Enter a tag.").max(50) }),
  z.strictObject({ type: z.literal("add_note"), body: TemplateBody }),
  z.strictObject({ type: z.literal("send_reply_template"), body: TemplateBody }),
  z.strictObject({ type: z.literal("run_ai_step"), step: z.enum(AI_STEPS) }),
]);
export type WorkflowAction = z.infer<typeof ActionSchema>;
export type WorkflowActionType = WorkflowAction["type"];

/** Plain-English names for the "Then" picker. */
export const ACTION_LABELS: Record<WorkflowActionType, string> = {
  set_field: "Set a field",
  assign: "Assign to",
  add_tag: "Add a tag",
  add_note: "Add an internal note",
  send_reply_template: "Send a reply",
  run_ai_step: "Run an AI step",
};

export const MAX_ACTIONS = 20;

export const ActionsSchema = z.array(ActionSchema).min(1, "Add at least one action.").max(MAX_ACTIONS);

/** A full rule as stored and as saved (the service adds id and position). */
export const WorkflowRuleSchema = z.object({
  name: z.string().trim().min(1, "Give the rule a name.").max(200),
  enabled: z.boolean().default(true),
  trigger: z.enum(WORKFLOW_TRIGGERS),
  conditions: ConditionsSchema,
  actions: ActionsSchema,
  stopProcessing: z.boolean().default(false),
});
export type WorkflowRule = z.infer<typeof WorkflowRuleSchema>;

/**
 * Checks set_field actions against the fields that exist: built-in values
 * must be allowed values, custom values must pass the field's own schema
 * (the same one every ticket write uses). Returns issues like
 * { path: "actions.0", message }.
 */
export function validateActions(actions: WorkflowAction[], customDefs: readonly FieldDefForSchema[]): ConditionIssue[] {
  const issues: ConditionIssue[] = [];
  actions.forEach((action, index) => {
    const path = `actions.${index}`;
    if (action.type !== "set_field") return;
    const { field, value } = action;
    if (field === "status" || field === "priority") {
      const allowed: readonly string[] = field === "status" ? TICKET_STATUSES : TICKET_PRIORITIES;
      if (typeof value !== "string" || !allowed.includes(value)) {
        issues.push({ path, message: `Choose a ${field}: ${allowed.join(", ")}.` });
      }
      return;
    }
    if (field === "team") {
      // Whether the department exists and is active is checked against the database by the service.
      if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
        issues.push({ path, message: "Choose a department." });
      }
      return;
    }
    if (field === "category") {
      if (value !== null && (typeof value !== "string" || value.trim().length > 100)) {
        issues.push({ path, message: "A category is text up to 100 characters." });
      }
      return;
    }
    if (!field.startsWith("custom.")) {
      issues.push({ path, message: `"${field}" can't be set by a workflow.` });
      return;
    }
    const def = customDefs.find((d) => d.key === field.slice("custom.".length));
    if (!def || def.archived) {
      issues.push({ path, message: `The field "${field.slice("custom.".length)}" doesn't exist or is archived.` });
      return;
    }
    if (value === null) return; // clears the field
    const parsed = valueSchema(def).safeParse(value);
    if (!parsed.success) issues.push({ path, message: `${def.label}: ${parsed.error.issues[0]?.message ?? "invalid value"}` });
  });
  return issues;
}
