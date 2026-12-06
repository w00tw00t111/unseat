// The built-in fields a report can be split by, with their labels. The
// Reports page, the builder, saved-report summaries and the SQL
// (groupSpec() in lib/reports/sql.ts) share this list, so a field added to
// the reports (Rule 7) shows up everywhere at once. No server imports here:
// client components read it too.

export const BUILT_IN_GROUPS = [
  "status",
  "priority",
  "category",
  "assignee",
  "team",
  "channel",
  "tag",
  "created_via",
  "confidential",
  "runbook_kind",
  "runbook_state",
  "is_runbook_task",
  "due",
  "is_merged",
] as const;
export type BuiltInGroup = (typeof BUILT_IN_GROUPS)[number];

export const BUILT_IN_GROUP_LABELS: Record<BuiltInGroup, string> = {
  status: "Status",
  priority: "Priority",
  category: "Category",
  assignee: "Assignee",
  team: "Department",
  channel: "Channel",
  tag: "Tag",
  created_via: "Created via",
  confidential: "Confidential",
  runbook_kind: "Runbook kind",
  runbook_state: "Runbook state",
  is_runbook_task: "Is runbook task",
  due: "Due",
  is_merged: "Is merged",
};

/** For the "Split by" pickers. */
export const BUILT_IN_GROUP_OPTIONS: { value: BuiltInGroup; label: string }[] = BUILT_IN_GROUPS.map((value) => ({ value, label: BUILT_IN_GROUP_LABELS[value] }));
