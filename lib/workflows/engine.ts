// Workflow engine entry point.
//
// Intake and the sweep call runWorkflows after a ticket is created, a reply
// arrives, or the AI changes fields. The rules engine itself is built on Day 2
// (Step 10); until then this does nothing, so callers can be wired today.

import { WORKFLOW_TRIGGERS } from "@/lib/db/schema/enums";

export type WorkflowTrigger = (typeof WORKFLOW_TRIGGERS)[number];

export type RunWorkflowsInput = {
  ticketId: string;
  trigger: WorkflowTrigger;
  /** How many workflow runs led here; the engine stops at 3 to prevent loops. */
  depth: number;
};

export type RunWorkflowsResult = {
  /** Fields the workflows changed, so callers can fire `field.changed`. */
  changedFields: string[];
};

export async function runWorkflows(input: RunWorkflowsInput): Promise<RunWorkflowsResult> {
  void input;
  return { changedFields: [] };
}
