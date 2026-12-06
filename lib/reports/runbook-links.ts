// Inbox links from the Runbooks section of /reports: each count opens the
// inbox filtered to the same runbooks or tasks. The conditions are in the
// workflow format the inbox reads from `q` (lib/workflows/conditions.ts), so
// a test can check that a link finds exactly what the report counted.

import { encodeFilters } from "@/components/tickets/filter-state";
import { OPEN_STATUSES } from "@/lib/reports/metrics";
import type { Condition, Conditions } from "@/lib/workflows/conditions";

/** Runbook tickets in one state. (The inbox leaves task tickets out unless asked.) */
export const runbooksInState = (state: "requested" | "active"): Conditions => ({ all: [{ field: "runbook_state", op: "eq", value: state }] });

/** Open runbook tasks past their due time in one department (sub-departments included), or with none. */
export function overdueTasksIn(teamId: string | null): Conditions {
  const department: Condition = teamId ? { field: "team", op: "eq", value: teamId } : { field: "team", op: "is_empty" };
  return {
    all: [
      { field: "is_runbook_task", op: "eq", value: true },
      { field: "status", op: "in", value: [...OPEN_STATUSES] },
      { field: "due_at", op: "lt", value: { $daysAgo: 0 } },
      department,
    ],
  };
}

/** The inbox showing tickets that match these conditions. */
export const inboxHref = (conditions: Conditions) => `/tickets?view=all&q=${encodeFilters(conditions)}`;
