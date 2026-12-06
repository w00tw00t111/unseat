"use client";

// The Reports filter bar's "More filters": how a ticket came in, whether
// it's confidential, and the HR Runbook fields (Rule 7). They sit behind one
// button so the everyday filters stay on one line; the group opens by itself
// when any of them is set. Same URL names as the report builder
// (lib/reports/params.ts).

import { Select } from "@/components/shell/form-controls";
import { RUNBOOK_KINDS, RUNBOOK_STATES } from "@/lib/db/schema/enums";

export type MoreFilterValues = {
  createdVia: string;
  confidential: string;
  runbookKind: string;
  runbookState: string;
  task: string;
  due: string;
};

export const MORE_FILTER_KEYS = ["createdVia", "confidential", "runbookKind", "runbookState", "task", "due"] as const;

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function MoreFilters({
  id,
  open,
  values,
  origins,
  onChange,
  className,
}: {
  id: string;
  /** Folded away, the selects stay in the form (display: none still submits). */
  open: boolean;
  values: MoreFilterValues;
  /** "Created via" choices, labelled as the inbox labels them. */
  origins: { value: string; label: string }[];
  onChange: () => void;
  className: string;
}) {
  const field = (key: keyof MoreFilterValues, label: string, empty: string, options: { value: string; label: string }[]) => (
    <span key={key} className="contents">
      <label className="sr-only" htmlFor={`report-${key}`}>{label}</label>
      <Select id={`report-${key}`} name={key} defaultValue={values[key]} onChange={onChange} className={className}>
        <option value="">{empty}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </Select>
    </span>
  );
  return (
    <div id={id} role="group" aria-label="More filters" className={open ? "contents" : "hidden"}>
      {field("createdVia", "Created via", "Created any way", origins)}
      {field("confidential", "Confidential", "Confidential or not", [
        { value: "yes", label: "Confidential" },
        { value: "no", label: "Not confidential" },
      ])}
      {field("runbookKind", "Runbook kind", "Any runbook kind", RUNBOOK_KINDS.map((k) => ({ value: k, label: title(k) })))}
      {field("runbookState", "Runbook state", "Any runbook state", RUNBOOK_STATES.map((k) => ({ value: k, label: title(k) })))}
      {field("task", "Is runbook task", "Runbook tasks left out", [
        { value: "yes", label: "Only runbook tasks" },
        { value: "any", label: "Tasks and other tickets" },
      ])}
      {field("due", "Due", "Any due time", [
        { value: "overdue", label: "Overdue now" },
        { value: "set", label: "Has a due time" },
        { value: "none", label: "No due time" },
      ])}
    </div>
  );
}
