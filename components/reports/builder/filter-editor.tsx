"use client";

// Which tickets a report counts: any field, built-in or custom (Rule 7).
// Choice fields pick one or more values from a menu; text, number, date and
// link fields match an exact value (D81). Each filter is a row you can
// change or remove, and "Add filter" offers the fields not used yet.

import { ChevronDown, Plus, X } from "lucide-react";
import { Fragment, useState } from "react";
import { Input, Select } from "@/components/shell/form-controls";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CHANNELS, RUNBOOK_KINDS, RUNBOOK_STATES, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import type { FieldFilters, ReportField } from "@/lib/reports/sql";
import { cn } from "@/lib/utils";

type Option = { value: string; label: string };

/** One filterable field and how to edit it. */
type FilterDef =
  | { key: string; label: string; kind: "multi"; options: Option[] }
  | { key: string; label: string; kind: "yesno" }
  // One value from a short list; `emptyLabel` says what no choice means.
  | { key: string; label: string; kind: "single"; emptyLabel: string; options: Option[] }
  | { key: string; label: string; kind: "exact"; inputType: "text" | "number" | "date" | "url" };

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function filterDefs(
  fields: ReportField[],
  assignees: { id: string; name: string }[],
  categories: string[],
  teams: { id: string; label: string }[] = [],
  /** "Created via" choices, labelled as the inbox labels them. */
  origins: Option[] = [],
): FilterDef[] {
  const people = assignees.map((a) => ({ value: a.id, label: a.name }));
  const defs: FilterDef[] = [
    { key: "status", label: "Status", kind: "multi", options: TICKET_STATUSES.map((s) => ({ value: s, label: title(s) })) },
    { key: "priority", label: "Priority", kind: "multi", options: TICKET_PRIORITIES.map((s) => ({ value: s, label: title(s) })) },
    { key: "category", label: "Category", kind: "multi", options: categories.map((c) => ({ value: c, label: c })) },
    { key: "assignee", label: "Assignee", kind: "multi", options: [{ value: "none", label: "Unassigned" }, ...people] },
    { key: "team", label: "Department", kind: "multi", options: [{ value: "none", label: "No department" }, ...teams.map((t) => ({ value: t.id, label: t.label }))] },
    { key: "channel", label: "Channel", kind: "multi", options: CHANNELS.map((c) => ({ value: c, label: title(c) })) },
    { key: "tag", label: "Tag", kind: "exact", inputType: "text" },
    { key: "created_via", label: "Created via", kind: "multi", options: origins },
    { key: "confidential", label: "Confidential", kind: "yesno" },
    // Merged tickets are duplicates, left out unless asked for (stored as includeMerged / isMerged).
    {
      key: "merged",
      label: "Merged tickets",
      kind: "single",
      emptyLabel: "Left out (duplicates)",
      options: [
        { value: "any", label: "Include merged tickets" },
        { value: "yes", label: "Only merged tickets" },
        { value: "no", label: "Only tickets not merged" },
      ],
    },
    // HR Runbooks. Task tickets are left out unless this filter asks for them.
    { key: "runbook_kind", label: "Runbook kind", kind: "multi", options: RUNBOOK_KINDS.map((k) => ({ value: k, label: title(k) })) },
    { key: "runbook_state", label: "Runbook state", kind: "multi", options: RUNBOOK_STATES.map((k) => ({ value: k, label: title(k) })) },
    {
      key: "is_runbook_task",
      label: "Is runbook task",
      kind: "single",
      emptyLabel: "No (tasks are left out)",
      options: [
        { value: "yes", label: "Yes, only tasks" },
        { value: "any", label: "Tasks and other tickets" },
      ],
    },
    {
      key: "due",
      label: "Due",
      kind: "single",
      emptyLabel: "Any",
      options: [
        { value: "overdue", label: "Overdue now" },
        { value: "set", label: "Has a due time" },
        { value: "none", label: "No due time" },
      ],
    },
  ];
  for (const f of fields) {
    if (f.archived || f.type === "paragraph") continue;
    const key = `custom.${f.key}`;
    if (f.type === "dropdown" || f.type === "multiselect") defs.push({ key, label: f.label, kind: "multi", options: f.options });
    else if (f.type === "agent") defs.push({ key, label: f.label, kind: "multi", options: people });
    else if (f.type === "checkbox") defs.push({ key, label: f.label, kind: "yesno" });
    else defs.push({ key, label: f.label, kind: "exact", inputType: f.type === "date" ? "date" : f.type === "number" || f.type === "decimal" ? "number" : f.type === "url" ? "url" : "text" });
  }
  return defs;
}

// Reading and writing one filter by key ("priority", "assignee", "custom.device_type").
const BUILT_IN_LISTS = {
  status: "status",
  priority: "priority",
  category: "category",
  team: "team",
  channel: "channel",
  assignee: "assigneeId",
  created_via: "createdVia",
  runbook_kind: "runbookKind",
  runbook_state: "runbookState",
} as const;

/** One-value filters, as the strings the controls hold and back. */
const SCALARS: Record<string, { read: (f: FieldFilters) => string | undefined; write: (f: FieldFilters, v: string | undefined) => void }> = {
  confidential: {
    read: (f) => (f.confidential === undefined ? undefined : String(f.confidential)),
    write: (f, v) => {
      if (v) f.confidential = v === "true";
      else delete f.confidential;
    },
  },
  is_runbook_task: {
    read: (f) => (f.isRunbookTask === "any" ? "any" : f.isRunbookTask === true ? "yes" : undefined),
    write: (f, v) => {
      if (v === "any") f.isRunbookTask = "any";
      else if (v === "yes") f.isRunbookTask = true;
      else delete f.isRunbookTask;
    },
  },
  merged: {
    read: (f) => (f.isMerged !== undefined ? (f.isMerged ? "yes" : "no") : f.includeMerged ? "any" : undefined),
    write: (f, v) => {
      delete f.includeMerged;
      delete f.isMerged;
      if (v === "any") f.includeMerged = true;
      else if (v === "yes" || v === "no") f.isMerged = v === "yes";
    },
  },
  due: {
    read: (f) => f.due,
    write: (f, v) => {
      if (v === "overdue" || v === "set" || v === "none") f.due = v;
      else delete f.due;
    },
  },
};

function getValue(f: FieldFilters, key: string): string[] {
  if (key === "tag") return f.tag ? [f.tag] : [];
  if (key in SCALARS) {
    const v = SCALARS[key].read(f);
    return v === undefined ? [] : [v];
  }
  if (key in BUILT_IN_LISTS) return (f[BUILT_IN_LISTS[key as keyof typeof BUILT_IN_LISTS]] as string[] | undefined) ?? [];
  const raw = f.custom?.[key.slice("custom.".length)];
  if (raw === undefined) return [];
  return (Array.isArray(raw) ? raw : [raw]).map(String);
}

function setValue(f: FieldFilters, key: string, values: string[] | null): FieldFilters {
  const next: FieldFilters = { ...f, custom: { ...(f.custom ?? {}) } };
  if (key === "tag") {
    if (values?.[0]) next.tag = values[0];
    else delete next.tag;
  } else if (key in SCALARS) {
    SCALARS[key].write(next, values?.[0] || undefined);
  } else if (key in BUILT_IN_LISTS) {
    const prop = BUILT_IN_LISTS[key as keyof typeof BUILT_IN_LISTS];
    if (values?.length) (next as Record<string, unknown>)[prop] = values;
    else delete next[prop];
  } else {
    const k = key.slice("custom.".length);
    if (values?.length) next.custom![k] = values.length === 1 ? values[0] : values;
    else delete next.custom![k];
  }
  if (!Object.keys(next.custom!).length) delete next.custom;
  return next;
}

/** The keys of the filters that are set. */
function activeKeys(f: FieldFilters): string[] {
  const keys: string[] = [];
  for (const [key, prop] of Object.entries(BUILT_IN_LISTS)) if ((f[prop] as string[] | undefined)?.length) keys.push(key);
  if (f.tag) keys.push("tag");
  for (const key of Object.keys(SCALARS)) if (SCALARS[key].read(f) !== undefined) keys.push(key);
  for (const k of Object.keys(f.custom ?? {})) keys.push(`custom.${k}`);
  return keys;
}

const TRIGGER = cn(
  "press flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-input bg-card px-2.5 text-left text-base outline-none sm:h-9 sm:text-sm",
  "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25 aria-expanded:border-ring",
);

export function FilterEditor({
  value,
  onChange,
  defs,
}: {
  value: FieldFilters;
  onChange: (next: FieldFilters) => void;
  defs: FilterDef[];
}) {
  // A filter just added from the menu shows up even before it has a value.
  const [pending, setPending] = useState<string[]>([]);
  const shown = [...new Set([...activeKeys(value), ...pending])].filter((k) => defs.some((d) => d.key === k));
  const unused = defs.filter((d) => !shown.includes(d.key));

  const change = (key: string, values: string[] | null) => {
    // An emptied filter keeps its row (set to "Any") until it's removed.
    if (values && values.length === 0) setPending((p) => (p.includes(key) ? p : [...p, key]));
    onChange(setValue(value, key, values));
  };
  const remove = (key: string) => {
    setPending((p) => p.filter((k) => k !== key));
    onChange(setValue(value, key, null));
  };

  return (
    <div className="grid gap-2">
      {shown.map((key) => {
        const def = defs.find((d) => d.key === key)!;
        const current = getValue(value, key);
        const id = `filter-${key.replace(/\W/g, "-")}`;
        return (
          <div key={key} className="grid grid-cols-[1fr_auto] items-end gap-1.5">
            <div className="grid min-w-0 gap-1">
              <label htmlFor={id} className="text-[0.75rem] text-muted-foreground">
                {def.label}
              </label>
              {def.kind === "multi" ? (
                <MultiPicker id={id} label={def.label} options={def.options} value={current} onChange={(v) => change(key, v)} />
              ) : def.kind === "single" ? (
                <Select id={id} value={current[0] ?? ""} onChange={(e) => change(key, e.target.value ? [e.target.value] : [])}>
                  <option value="">{def.emptyLabel}</option>
                  {def.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ) : def.kind === "yesno" ? (
                <Select id={id} value={current[0] ?? ""} onChange={(e) => change(key, e.target.value ? [e.target.value] : [])}>
                  <option value="">Any</option>
                  <option value="true">Yes</option>
                  <option value="false">No</option>
                </Select>
              ) : (
                <ExactInput id={id} type={def.inputType} value={current[0] ?? ""} onCommit={(v) => change(key, v ? [v] : [])} />
              )}
            </div>
            <button
              type="button"
              onClick={() => remove(key)}
              aria-label={`Remove the ${def.label} filter`}
              className="press inline-flex size-11 items-center justify-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:size-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
            >
              <X aria-hidden className="size-4" />
            </button>
          </div>
        );
      })}
      {unused.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger className="press inline-flex h-11 w-fit items-center gap-1.5 rounded-lg px-2 text-[0.82rem] text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground">
            <Plus aria-hidden className="size-4" />
            Add filter
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-80 w-56 overflow-y-auto">
            {[
              { label: "Ticket fields", defs: unused.filter((d) => !d.key.startsWith("custom.")) },
              { label: "Custom fields", defs: unused.filter((d) => d.key.startsWith("custom.")) },
            ]
              .filter((g) => g.defs.length > 0)
              .map((g, i) => (
                <Fragment key={g.label}>
                  {i > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{g.label}</DropdownMenuLabel>
                    {g.defs.map((d) => (
                      <DropdownMenuItem key={d.key} onClick={() => setPending((p) => [...p, d.key])}>
                        {d.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </Fragment>
              ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** Pick one or more values from a menu; the button lists what's picked. */
function MultiPicker({ id, label, options, value, onChange }: { id: string; label: string; options: Option[]; value: string[]; onChange: (v: string[]) => void }) {
  const picked = options.filter((o) => value.includes(o.value));
  const summary = picked.length === 0 ? "Any" : picked.length <= 2 ? picked.map((o) => o.label).join(", ") : `${picked.length} selected`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger id={id} className={TRIGGER} aria-label={`${label}: ${summary}`}>
        <span className={cn("truncate", picked.length === 0 && "text-muted-foreground")}>{summary}</span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-h-80 w-(--anchor-width) min-w-48 overflow-y-auto">
        {options.length === 0 && <p className="px-2 py-1.5 text-[0.8rem] text-muted-foreground">Nothing to pick yet.</p>}
        {options.map((o) => (
          <DropdownMenuCheckboxItem
            key={o.value}
            checked={value.includes(o.value)}
            onCheckedChange={(checked) => onChange(checked ? [...value, o.value] : value.filter((v) => v !== o.value))}
          >
            {o.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** An exact-match value, applied when you press Enter or leave the field. */
function ExactInput({ id, type, value, onCommit }: { id: string; type: string; value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const commit = () => draft.trim() !== value && onCommit(draft.trim());
  return (
    <Input
      id={id}
      type={type}
      value={draft}
      placeholder="Exact value"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      }}
    />
  );
}
