"use client";

// The inbox filter bar. It's a plain GET form, so every filter lives in the
// URL (shareable, back button works, no client state). Changing a select
// submits right away; the search box submits on Enter.

import { Search, X } from "lucide-react";
import Link from "next/link";
import { useRef } from "react";
import { Input, Select } from "@/components/shell/form-controls";
import { cn } from "@/lib/utils";
import { PRIORITY_LABEL, STATUS_LABEL } from "./chips";

export type FilterField = { key: string; label: string; options: { value: string; label: string }[] };

export type FilterValues = {
  view: string;
  q: string;
  status: string;
  priority: string;
  assignee: string;
  sla: string;
  custom: Record<string, string>;
};

export function TicketFilters({
  values,
  fields,
  assignees,
}: {
  values: FilterValues;
  fields: FilterField[];
  assignees: { id: string; name: string }[];
}) {
  const form = useRef<HTMLFormElement>(null);
  const submit = () => form.current?.requestSubmit();
  const active =
    values.q || values.status || values.priority || values.assignee || values.sla || Object.values(values.custom).some(Boolean);

  const select = "w-full sm:w-auto sm:min-w-32";

  return (
    <form ref={form} role="search" action="/tickets" className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      {/* Keep the saved view when filtering inside it. */}
      <input type="hidden" name="view" value={values.view} />
      <div className="relative min-w-0 sm:w-64">
        <label htmlFor="ticket-search" className="sr-only">
          Search tickets
        </label>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input id="ticket-search" name="q" type="search" defaultValue={values.q} placeholder="Search tickets or #123" className="pl-9" />
      </div>

      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <label className="sr-only" htmlFor="filter-status">Status</label>
        <Select id="filter-status" name="status" defaultValue={values.status} onChange={submit} className={select}>
          <option value="">Any status</option>
          {Object.entries(STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </Select>

        <label className="sr-only" htmlFor="filter-priority">Priority</label>
        <Select id="filter-priority" name="priority" defaultValue={values.priority} onChange={submit} className={select}>
          <option value="">Any priority</option>
          {Object.entries(PRIORITY_LABEL).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </Select>

        <label className="sr-only" htmlFor="filter-assignee">Assignee</label>
        <Select id="filter-assignee" name="assignee" defaultValue={values.assignee} onChange={submit} className={select}>
          <option value="">Anyone</option>
          <option value="none">Unassigned</option>
          {assignees.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </Select>

        <label className="sr-only" htmlFor="filter-sla">SLA</label>
        <Select id="filter-sla" name="sla" defaultValue={values.sla} onChange={submit} className={select}>
          <option value="">Any SLA</option>
          <option value="soon">Breaching soon</option>
          <option value="breached">Breached</option>
        </Select>

        {/* Rule 7: every dropdown custom field is a filter too. */}
        {fields.map((field) => (
          <span key={field.key} className="contents">
            <label className="sr-only" htmlFor={`filter-${field.key}`}>{field.label}</label>
            <Select
              id={`filter-${field.key}`}
              name={`cf.${field.key}`}
              defaultValue={values.custom[field.key] ?? ""}
              onChange={submit}
              className={select}
            >
              <option value="">Any {field.label.toLowerCase()}</option>
              {field.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </Select>
          </span>
        ))}
      </div>

      {active && (
        <Link
          href={`/tickets?view=${values.view}`}
          className={cn(
            "press inline-flex h-11 items-center gap-1 self-start rounded-lg px-2.5 text-[0.82rem] text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 sm:self-auto",
            "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
          )}
        >
          <X aria-hidden className="size-3.5" />
          Clear filters
        </Link>
      )}
      {/* Enter in the search box submits; a visually hidden button keeps the form accessible. */}
      <button type="submit" className="sr-only">Search tickets</button>
    </form>
  );
}
