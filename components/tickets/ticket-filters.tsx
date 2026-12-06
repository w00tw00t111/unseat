"use client";

// The inbox filter bar. Every filter is one conditions value in the workflow
// format (filter-state.ts), kept in the URL as ?q=, so a filtered list is a
// link and the back button works.
//
// The quick filters each set one condition: Status, Priority, Assignee, Age,
// Last updated, SLA, and one per dropdown field. "+ Filter" opens the same
// condition builder workflows use, for any field and AND/OR groups. Search
// text is separate (?search=): it narrows the list but isn't part of a view.
//
// A dependent dropdown's filter (Model under Make) lists its options grouped
// by parent. With a parent filter set it offers only that parent's options,
// and changing the parent filter drops a child filter that no longer fits.

import { Popover } from "@base-ui/react/popover";
import { ListFilter, Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Input, Select } from "@/components/shell/form-controls";
import { ConditionBuilder } from "@/components/workflows/condition-builder";
import type { Agent } from "@/components/workflows/value-picker";
import { chainOrder } from "@/lib/fields/chain";
import type { Condition, ConditionGroup, Conditions, FieldInfo } from "@/lib/workflows/conditions";
import { cn } from "@/lib/utils";
import { PRIORITY_LABEL, STATUS_LABEL } from "./chips";
import { INDENT } from "./department-field";
import { departmentChoice, departmentCondition, encodeFilters, extraCount, hasFilters, joinFilters, setSlot, splitFilters, type SlotKey } from "./filter-state";

export type FilterField = {
  key: string;
  label: string;
  type: "dropdown" | "multiselect" | "checkbox" | "agent";
  options: { value: string; label: string; parent?: string }[];
  /** A dependent dropdown's parent field key. */
  dependsOn?: string | null;
};

const OPEN_STATUSES = ["new", "open", "pending"];
const AGE_DAYS = [1, 7, 30, 45, 90];
const UPDATED_DAYS = [1, 3, 7, 30];
const SLA_LABEL: Record<string, string> = { on_track: "On track", breaching_soon: "Breaching soon", breached: "Breached", met: "Met" };
/** Shown when a quick filter's condition is something its menu can't express (edit it in + Filter). */
const CUSTOM = "__custom";

const sameSet = (a: unknown, b: string[]) => Array.isArray(a) && a.length === b.length && b.every((v) => a.includes(v));
const listOf = (value: Condition["value"]) => (Array.isArray(value) ? value : value === undefined ? [] : [value]);
const daysAgo = (value: Condition["value"]) =>
  value && typeof value === "object" && !Array.isArray(value) && "$daysAgo" in value ? Number(value.$daysAgo) : null;
const isMe = (value: Condition["value"]) => Boolean(value && typeof value === "object" && !Array.isArray(value) && "$me" in value);

/** The select value that shows a slot's condition. */
function slotValue(slot: SlotKey, c: Condition | undefined): string {
  if (!c) return "";
  const values = listOf(c.value);
  switch (slot) {
    case "status":
      if (sameSet(values, OPEN_STATUSES)) return "not_resolved";
      return values.length === 1 && typeof values[0] === "string" ? values[0] : CUSTOM;
    case "priority":
      if (sameSet(values, ["high", "urgent"])) return "high_urgent";
      return values.length === 1 && typeof values[0] === "string" ? values[0] : CUSTOM;
    case "assignee":
      if (c.op === "is_empty") return "none";
      if (isMe(c.value)) return "me";
      return typeof c.value === "string" ? c.value : CUSTOM;
    case "team":
      return departmentChoice(c) ?? CUSTOM;
    case "age":
    case "updated": {
      const n = daysAgo(c.value);
      return n !== null && (slot === "age" ? AGE_DAYS : UPDATED_DAYS).includes(n) ? String(n) : CUSTOM;
    }
    default:
      return typeof c.value === "string" || typeof c.value === "boolean" ? String(c.value) : CUSTOM;
  }
}

/** The condition a select value stands for, or null for "any". */
function slotCondition(slot: SlotKey, value: string, field?: FilterField): Condition | null {
  if (!value || value === CUSTOM) return null;
  switch (slot) {
    case "status":
      return { field: "status", op: "in", value: value === "not_resolved" ? OPEN_STATUSES : [value] };
    case "priority":
      return { field: "priority", op: "in", value: value === "high_urgent" ? ["high", "urgent"] : [value] };
    case "team":
      return departmentCondition(value);
    case "assignee":
      if (value === "none") return { field: "assignee", op: "is_empty" };
      return { field: "assignee", op: "eq", value: value === "me" ? { $me: true } : value };
    case "age":
      return { field: "created_at", op: "lt", value: { $daysAgo: Number(value) } };
    case "updated":
      return { field: "updated_at", op: "lt", value: { $daysAgo: Number(value) } };
    case "sla":
      return { field: "sla_status", op: "eq", value };
    default: {
      const op = field?.type === "multiselect" ? "contains" : "eq";
      return { field: slot, op, value: field?.type === "checkbox" ? value === "true" : value };
    }
  }
}

/** Every field below `key` in a chain (Model and Color under Make). */
function descendants(fields: FilterField[], key: string): string[] {
  const children = fields.filter((f) => f.dependsOn === key).map((f) => f.key);
  return children.flatMap((child) => [child, ...descendants(fields, child)]);
}

/** A child filter's options: under the chosen parent value, or all of them grouped by parent. */
function ChildOptions({ field, parent, parentValue }: { field: FilterField; parent: FilterField; parentValue: string }) {
  if (parentValue) {
    return field.options
      .filter((o) => o.parent === parentValue)
      .map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ));
  }
  return parent.options.map((p) => {
    const under = field.options.filter((o) => o.parent === p.value);
    if (under.length === 0) return null;
    return (
      <optgroup key={p.value} label={p.label}>
        {under.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </optgroup>
    );
  });
}

const select = "w-full sm:w-auto sm:min-w-32";
const QUIET =
  "press inline-flex h-11 items-center gap-1.5 rounded-lg px-2.5 text-[0.82rem] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9";

export function TicketFilters({
  conditions,
  search,
  view,
  fields,
  assignees,
  // Defaults keep a partial render (an older page passing fewer props) from crashing.
  departments = [],
  catalog,
  issues = {},
}: {
  conditions: Conditions;
  search: string;
  /** The view in the URL ("all" for no view), kept while filtering. */
  view: string;
  fields: FilterField[];
  assignees: Agent[];
  /** Active departments in tree order, for the Department filter. */
  departments?: { id: string; name: string; depth: number }[];
  /** Fields "+ Filter" offers (the workflows catalog, archived fields left out). */
  catalog: FieldInfo[];
  /** Problems the server found in the conditions, keyed by path ("all.1"). */
  issues?: Record<string, string>;
}) {
  const router = useRouter();
  // The latest filters, ahead of the URL: two quick changes in a row (before the
  // first navigation lands) must build on each other, not on the old props.
  // Each change is its own event, and React re-renders between them.
  const [latest, setLatest] = useState(conditions);
  const { slots, extra } = splitFilters(conditions);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [draft, setDraft] = useState<ConditionGroup>(extra);

  const go = (next: Conditions, nextSearch = search, nextView = view) => {
    setLatest(next);
    const params = new URLSearchParams();
    params.set("view", nextView);
    if (nextSearch.trim()) params.set("search", nextSearch.trim());
    // On a saved view, an empty q still counts: without it the view's own
    // conditions would come back as soon as the last filter is removed.
    if (hasFilters(next) || nextView !== "all") params.set("q", encodeFilters(next));
    router.push(`/tickets?${params}`);
  };

  const changeSlot = (slot: SlotKey, value: string, field?: FilterField) => {
    let next = setSlot(latest, slot, slotCondition(slot, value, field));
    // A new Make makes the Model and Color filters meaningless: drop them.
    if (field) for (const key of descendants(fields, field.key)) next = setSlot(next, `custom.${key}`, null);
    go(next);
  };

  const quick = (slot: SlotKey, label: string, options: [string, string][], anyLabel: string) => {
    const value = slotValue(slot, slots[slot]);
    return (
      <span className="contents">
        <label className="sr-only" htmlFor={`filter-${slot}`}>{label}</label>
        <Select id={`filter-${slot}`} value={value} onChange={(e) => changeSlot(slot, e.target.value)} className={select}>
          <option value="">{anyLabel}</option>
          {options.map(([v, text]) => (
            <option key={v} value={v}>{text}</option>
          ))}
          {value === CUSTOM && (
            <option value={CUSTOM} disabled>
              Custom (see Filters)
            </option>
          )}
        </Select>
      </span>
    );
  };

  const moreCount = extraCount(extra);
  // Only without a saved view: on a view, "Reset filters" (view bar) goes back
  // to its own filters, and leaving it means picking another view.
  const active = view === "all" && (hasFilters(conditions) || Boolean(search));

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <form
        role="search"
        className="relative min-w-0 sm:w-64"
        onSubmit={(e) => {
          e.preventDefault();
          go(latest, String(new FormData(e.currentTarget).get("search") ?? ""));
        }}
      >
        <label htmlFor="ticket-search" className="sr-only">
          Search tickets
        </label>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input id="ticket-search" name="search" type="search" defaultValue={search} placeholder="Search tickets or #123" className="pl-9" />
        <button type="submit" className="sr-only">Search tickets</button>
      </form>

      <div role="group" aria-label="Filters" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        {quick("status", "Status", [["not_resolved", "Not resolved"], ...Object.entries(STATUS_LABEL)], "Any status")}
        {quick("priority", "Priority", [["high_urgent", "High or urgent"], ...Object.entries(PRIORITY_LABEL)], "Any priority")}
        {departments.length > 0 &&
          quick(
            "team",
            "Department",
            [["mine", "My departments"], ...departments.map((d): [string, string] => [d.id, `${INDENT.repeat(d.depth)}${d.name}`])],
            "Any department",
          )}
        {quick("assignee", "Assignee", [["me", "Me"], ["none", "Unassigned"], ...assignees.map((a): [string, string] => [a.id, a.name])], "Anyone")}
        {quick("age", "Age", AGE_DAYS.map((n): [string, string] => [String(n), `Older than ${n} ${n === 1 ? "day" : "days"}`]), "Any age")}
        {quick("updated", "Last updated", UPDATED_DAYS.map((n): [string, string] => [String(n), `No update for ${n} ${n === 1 ? "day" : "days"}`]), "Any update time")}
        {quick("sla", "SLA", Object.entries(SLA_LABEL), "Any SLA")}

        {/* Rule 7: every dropdown custom field is a quick filter too. */}
        {chainOrder(fields).map((field) => {
          const slot = `custom.${field.key}` as const;
          const parent = field.dependsOn ? fields.find((f) => f.key === field.dependsOn) : undefined;
          const parentValue = parent ? slotValue(`custom.${parent.key}`, slots[`custom.${parent.key}`]) : "";
          const value = slotValue(slot, slots[slot]);
          return (
            <span key={field.key} className="contents">
              <label className="sr-only" htmlFor={`filter-${field.key}`}>{field.label}</label>
              <Select id={`filter-${field.key}`} value={value} onChange={(e) => changeSlot(slot, e.target.value, field)} className={select}>
                <option value="">Any {field.label.toLowerCase()}</option>
                {parent ? (
                  <ChildOptions field={field} parent={parent} parentValue={parentValue === CUSTOM ? "" : parentValue} />
                ) : (
                  field.options.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))
                )}
                {value === CUSTOM && (
                  <option value={CUSTOM} disabled>
                    Custom (see Filters)
                  </option>
                )}
              </Select>
            </span>
          );
        })}

        <Popover.Root
          open={builderOpen}
          onOpenChange={(open) => {
            // Start from what's applied each time, so a cancelled edit leaves no trace.
            if (open) setDraft(extra);
            setBuilderOpen(open);
          }}
        >
          <Popover.Trigger
            className={cn(
              QUIET,
              "col-span-2 border bg-card font-medium sm:col-span-1 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary",
              moreCount > 0 && "border-link/40 text-link",
            )}
          >
            <ListFilter aria-hidden className="size-4" />
            {moreCount > 0 ? `Filters (${moreCount})` : "Add filter"}
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner side="bottom" align="start" sideOffset={6} collisionPadding={12} className="z-50">
              <Popover.Popup
                className={cn(
                  "w-[min(42rem,calc(100vw-1.5rem))] origin-(--transform-origin) rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg outline-none",
                  "transition-[transform,opacity] duration-150 ease-(--ease-out) data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 motion-reduce:transition-none",
                )}
              >
                <Popover.Title className="text-[0.95rem] font-medium">More filters</Popover.Title>
                <Popover.Description className="mt-0.5 text-[0.8rem] text-muted-foreground">
                  Any field, combined with the filters in the bar. &quot;Me&quot; means whoever is looking.
                </Popover.Description>
                <form
                  className="mt-3 grid gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setBuilderOpen(false);
                    go(joinFilters({ slots: splitFilters(latest).slots, extra: draft }));
                  }}
                >
                  <div className="max-h-[min(60dvh,28rem)] overflow-y-auto">
                    <ConditionBuilder
                      value={draft}
                      onChange={setDraft}
                      fields={catalog}
                      agents={assignees}
                      issues={issues}
                      idPrefix="filter"
                      allowTokens
                    />
                  </div>
                  <div className="flex flex-col-reverse gap-2 border-t pt-3 sm:flex-row sm:justify-end">
                    <Popover.Close className={cn(QUIET, "justify-center border bg-card px-3.5 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}>
                      Cancel
                    </Popover.Close>
                    <button
                      type="submit"
                      className={cn(QUIET, "justify-center bg-primary px-3.5 font-medium text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85")}
                    >
                      Apply filters
                    </button>
                  </div>
                </form>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      </div>

      {active && (
        <button
          type="button"
          onClick={() => go({ all: [] }, "", "all")}
          className={cn(QUIET, "self-start text-muted-foreground sm:self-auto [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground")}
        >
          <X aria-hidden className="size-3.5" />
          Clear filters
        </button>
      )}
    </div>
  );
}
