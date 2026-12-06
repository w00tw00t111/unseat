// Turning a runbook template into a dated task list.
//
// Pure, so the preview (nothing written yet) and Start (everything written
// in one transaction) always agree: both call planTasks with the same inputs.
//
// - A task whose conditions don't match this runbook is left out. Template
//   conditions use the workflow condition format against RUNBOOK_TASK_FIELDS
//   (the runbook's kind and what's known about the person), so an admin can
//   say "only for remote staff" or "only for contractors".
// - Each included task is due a number of business days from the key date
//   (lib/runbooks/business-days.ts).
// - A task waits (blocked) until every task it depends on is done. A
//   dependency on a task that was left out is dropped: nothing would ever
//   finish it.

import type { BusinessCalendar } from "@/lib/sla/calendar";
import { evaluateConditions, type Conditions, type FieldCatalog } from "@/lib/workflows/conditions";
import { taskDueAt, type LocalDate } from "./business-days";
import type { RUNBOOK_KINDS, RUNBOOK_OWNER_KINDS, RUNBOOK_STAKEHOLDER_ROLES } from "@/lib/db/schema/enums";

export type RunbookKind = (typeof RUNBOOK_KINDS)[number];
export type RunbookOwnerKind = (typeof RUNBOOK_OWNER_KINDS)[number];
export type RunbookStakeholderRole = (typeof RUNBOOK_STAKEHOLDER_ROLES)[number];

/** One step of a template version, as stored in runbook_template_tasks. */
export type TemplateTask = {
  key: string;
  title: string;
  bodyMd: string;
  ownerKind: RunbookOwnerKind;
  ownerTeamId: string | null;
  ownerUserId: string | null;
  ownerStakeholderRole: RunbookStakeholderRole | null;
  offsetDays: number;
  dueTime: string | null;
  dependsOn: string[];
  conditions: unknown;
  day1Blocking: boolean;
  isApproval: boolean;
  position: number;
};

/** What template conditions can test. */
export type RunbookFacts = {
  kind: RunbookKind;
  confidential: boolean;
  employmentType?: string;
  location?: string;
  department?: string;
};

/** The fields template task conditions use (the template editor offers the same list). */
export const RUNBOOK_TASK_FIELDS: FieldCatalog = {
  "runbook.kind": {
    field: "runbook.kind",
    label: "Runbook kind",
    type: "enum",
    options: [
      { value: "onboarding", label: "Onboarding" },
      { value: "offboarding", label: "Offboarding" },
    ],
    custom: false,
  },
  "runbook.employment_type": { field: "runbook.employment_type", label: "Employment type", type: "text", custom: false },
  "runbook.location": { field: "runbook.location", label: "Location", type: "text", custom: false },
  "runbook.department": { field: "runbook.department", label: "Person's department", type: "text", custom: false },
  "runbook.confidential": { field: "runbook.confidential", label: "Confidential", type: "boolean", custom: false },
};

function factValues(facts: RunbookFacts): Record<string, unknown> {
  return {
    "runbook.kind": facts.kind,
    "runbook.employment_type": facts.employmentType ?? null,
    "runbook.location": facts.location ?? null,
    "runbook.department": facts.department ?? null,
    "runbook.confidential": facts.confidential,
  };
}

/** True when the task belongs in this runbook. Empty or unreadable conditions include it. */
export function taskApplies(task: Pick<TemplateTask, "conditions">, facts: RunbookFacts): boolean {
  const conditions = task.conditions as Conditions | null;
  if (!conditions || typeof conditions !== "object" || !("all" in conditions || "any" in conditions)) return true;
  return evaluateConditions(conditions, { values: factValues(facts), catalog: RUNBOOK_TASK_FIELDS });
}

export type PlannedTask = TemplateTask & {
  dueDate: LocalDate;
  dueAt: Date;
  /** Waiting on another task (dependsOn, minus tasks that were left out). */
  blocked: boolean;
};

export type PlanInput = {
  kind: RunbookKind;
  anchorDate: LocalDate;
  cutoffAt: Date | null;
  calendar: BusinessCalendar;
  facts: RunbookFacts;
};

/** The tasks this runbook gets, earliest due first, and the keys left out by their conditions. */
export function planTasks(template: readonly TemplateTask[], input: PlanInput): { tasks: PlannedTask[]; skipped: string[] } {
  const included = template.filter((t) => taskApplies(t, input.facts));
  const keys = new Set(included.map((t) => t.key));
  const tasks = included.map((t): PlannedTask => {
    const dependsOn = t.dependsOn.filter((k) => k !== t.key && keys.has(k));
    const { dueDate, dueAt } = taskDueAt(
      { kind: input.kind, anchorDate: input.anchorDate, offsetDays: t.offsetDays, dueTime: t.dueTime, cutoffAt: input.cutoffAt },
      input.calendar,
    );
    return { ...t, dependsOn, dueDate, dueAt, blocked: dependsOn.length > 0 };
  });
  tasks.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.position - b.position);
  return { tasks, skipped: template.filter((t) => !keys.has(t.key)).map((t) => t.key) };
}

/** Where a task stands, for unblocking. A rejected approval is closed but satisfies nothing. */
export type TaskProgress = { key: string; dependsOn: readonly string[]; blocked: boolean; state: "open" | "done" | "rejected" };

/**
 * Tasks that can start now: still blocked, every dependency done. A
 * dependency that isn't in the list (left out at start) counts as done.
 */
export function newlyUnblocked(tasks: readonly TaskProgress[]): string[] {
  const state = new Map(tasks.map((t) => [t.key, t.state]));
  return tasks
    .filter((t) => t.blocked && t.state === "open")
    .filter((t) => t.dependsOn.every((k) => !state.has(k) || state.get(k) === "done"))
    .map((t) => t.key);
}
