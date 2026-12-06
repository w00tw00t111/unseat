"use client";

// The Reports filter bar: a date range plus any field (Rule 7). Like the
// inbox filters it's a plain GET form, so every filter lives in the URL and
// a report can be bookmarked or shared. Changing a select submits right away;
// custom dates submit with the "Apply dates" button.

import { ChevronDown, SlidersHorizontal, X } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { Input, Select } from "@/components/shell/form-controls";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/components/tickets/chips";
import { RANGE_PRESETS } from "@/lib/reports/params";
import { cn } from "@/lib/utils";
import { filterClass, MORE_FILTER_KEYS, MoreFilters, type MoreFilterValues } from "./more-filters";
import { useSubmitEarlyChanges } from "./use-early-changes";

export type ReportFilterField = { key: string; label: string; options: { value: string; label: string }[] };

export type ReportFilterValues = {
  range: string;
  from: string;
  to: string;
  status: string;
  priority: string;
  category: string;
  assignee: string;
  team: string;
  groupBy: string;
  custom: Record<string, string>;
  /** Created via, Confidential and the runbook fields, under "More filters". */
  more: MoreFilterValues;
};

const QUIET_BUTTON = cn(
  "press inline-flex h-11 items-center gap-1 rounded-lg px-2.5 text-[0.82rem] text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9",
  "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
);

export function ReportFilters({
  values,
  fields,
  assignees,
  categories,
  teams,
  origins,
}: {
  values: ReportFilterValues;
  fields: ReportFilterField[];
  assignees: { id: string; name: string }[];
  categories: string[];
  /** Departments the viewer can see, labelled "IT › Network". */
  teams: { id: string; label: string }[];
  /** "Created via" choices, labelled as the inbox labels them. */
  origins: { value: string; label: string }[];
}) {
  const form = useRef<HTMLFormElement>(null);
  const [range, setRange] = useState(values.range);
  const submit = () => form.current?.requestSubmit();
  useSubmitEarlyChanges(form);
  const moreCount = MORE_FILTER_KEYS.filter((k) => values.more[k]).length;
  const activeCount = [values.status, values.priority, values.category, values.assignee, values.team, ...Object.values(values.custom)].filter(Boolean).length + moreCount;
  const active = activeCount > 0;
  // "More filters" opens by itself when one of them is set, so a set filter is never hidden.
  const [moreOpen, setMoreOpen] = useState(moreCount > 0);
  // On a phone the field filters fold away behind one button (open when some are set),
  // so the numbers start on the first screen. From sm up they're always shown.
  const [fieldsOpen, setFieldsOpen] = useState(active);
  const select = "w-full sm:w-auto sm:min-w-32";

  return (
    <form ref={form} action="/reports" aria-label="Report filters" className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <input type="hidden" name="groupBy" value={values.groupBy} />

      <label className="sr-only" htmlFor="report-range">Date range</label>
      <Select
        id="report-range"
        name="range"
        value={range}
        onChange={(e) => {
          setRange(e.target.value);
          if (e.target.value !== "custom") requestAnimationFrame(submit);
        }}
        className={select}
      >
        {RANGE_PRESETS.map((p) => (
          <option key={p.value} value={p.value}>{p.label}</option>
        ))}
        <option value="custom">Custom dates</option>
      </Select>

      {range === "custom" && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="report-from">From</label>
          <Input id="report-from" name="from" type="date" defaultValue={values.from} max={values.to} required className="w-auto" />
          <span aria-hidden className="text-muted-foreground">–</span>
          <label className="sr-only" htmlFor="report-to">To</label>
          <Input id="report-to" name="to" type="date" defaultValue={values.to} required className="w-auto" />
          <button
            type="submit"
            className="press inline-flex h-11 items-center rounded-lg bg-primary px-3 text-[0.82rem] font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85"
          >
            Apply dates
          </button>
        </div>
      )}

      <button
        type="button"
        aria-expanded={fieldsOpen}
        aria-controls="report-field-filters"
        onClick={() => setFieldsOpen((o) => !o)}
        className={cn(QUIET_BUTTON, "self-start border sm:hidden")}
      >
        <SlidersHorizontal aria-hidden className="size-3.5" />
        {active ? `Filters (${activeCount})` : "Filters"}
        <ChevronDown aria-hidden className={cn("size-3.5 transition-transform duration-150", fieldsOpen && "rotate-180")} />
      </button>

      {/* From sm up the filters join the form's own row (display: contents), so the
          date range shares a line with them instead of sitting alone above. */}
      <div id="report-field-filters" className={cn("grid-cols-2 gap-2 sm:contents", fieldsOpen ? "grid" : "hidden")}>
        <label className="sr-only" htmlFor="report-status">Status</label>
        <Select id="report-status" name="status" defaultValue={values.status} onChange={submit} className={filterClass(values.status, select)}>
          <option value="">Any status</option>
          {Object.entries(STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </Select>

        <label className="sr-only" htmlFor="report-priority">Priority</label>
        <Select id="report-priority" name="priority" defaultValue={values.priority} onChange={submit} className={filterClass(values.priority, select)}>
          <option value="">Any priority</option>
          {Object.entries(PRIORITY_LABEL).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </Select>

        {categories.length > 0 && (
          <>
            <label className="sr-only" htmlFor="report-category">Category</label>
            <Select id="report-category" name="category" defaultValue={values.category} onChange={submit} className={filterClass(values.category, select)}>
              <option value="">Any category</option>
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </Select>
          </>
        )}

        <label className="sr-only" htmlFor="report-assignee">Assignee</label>
        <Select id="report-assignee" name="assignee" defaultValue={values.assignee} onChange={submit} className={filterClass(values.assignee, select)}>
          <option value="">Anyone</option>
          <option value="none">Unassigned</option>
          {assignees.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </Select>

        {teams.length > 0 && (
          <>
            <label className="sr-only" htmlFor="report-team">Department</label>
            <Select id="report-team" name="team" defaultValue={values.team} onChange={submit} className={filterClass(values.team, select)}>
              <option value="">Any department</option>
              <option value="none">No department</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </Select>
          </>
        )}

        {/* Rule 7: every custom field with options is a filter too. */}
        {fields.map((field) => (
          <span key={field.key} className="contents">
            <label className="sr-only" htmlFor={`report-cf-${field.key}`}>{field.label}</label>
            <Select id={`report-cf-${field.key}`} name={`cf.${field.key}`} defaultValue={values.custom[field.key] ?? ""} onChange={submit} className={filterClass(values.custom[field.key], select)}>
              <option value="">Any {field.label.toLowerCase()}</option>
              {field.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </Select>
          </span>
        ))}

        <button
          type="button"
          aria-expanded={moreOpen}
          aria-controls="report-more-filters"
          onClick={() => setMoreOpen((o) => !o)}
          // With one set, the toggle reads as part of the active filters, not as a hint.
          className={cn(QUIET_BUTTON, "col-span-2 justify-self-start", moreCount > 0 && "font-medium text-foreground")}
        >
          {moreCount > 0 ? `More filters (${moreCount})` : "More filters"}
          <ChevronDown aria-hidden className={cn("size-3.5 transition-transform duration-150 motion-reduce:transition-none", moreOpen && "rotate-180")} />
        </button>
        {/* Hidden, not removed, when folded: a set filter still goes with the next change. */}
        <MoreFilters id="report-more-filters" open={moreOpen} values={values.more} origins={origins} onChange={submit} className={select} />
      </div>

      {active && (
        <Link
          href={`/reports?${new URLSearchParams({ range: values.range, ...(values.range === "custom" ? { from: values.from, to: values.to } : {}), groupBy: values.groupBy })}`}
          className={cn(QUIET_BUTTON, "self-start sm:self-auto")}
        >
          <X aria-hidden className="size-3.5" />
          Clear filters
        </Link>
      )}
      <noscript>
        <button type="submit" className={QUIET_BUTTON}>Apply filters</button>
      </noscript>
    </form>
  );
}
