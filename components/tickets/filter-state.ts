// The inbox's filters as one value: a conditions object in the workflow
// format (lib/workflows/conditions.ts), the same thing a saved view stores.
//
// - In the URL it's `?q=` (base64url JSON), so any filtered list is a link.
// - The quick filters in the bar (Status, Priority, Assignee, Age, Last
//   updated, SLA, and one per dropdown field) each own one top-level
//   condition, found by its field and operator: a "slot".
// - Everything else ("+ Filter": any field, AND/OR groups) is the "extra"
//   part, edited in the condition builder.
//
// Pure (no React, no database), so the page, the bar and the tests share it.

import type { Condition, ConditionGroup, ConditionNode, Conditions } from "@/lib/workflows/conditions";

export const EMPTY: Conditions = { all: [] };

const isGroup = (node: ConditionNode): node is ConditionGroup => "all" in node || "any" in node;
const itemsOf = (group: ConditionGroup): ConditionNode[] => ("all" in group ? group.all : group.any);

// ---------------------------------------------------------------------------
// URL
// ---------------------------------------------------------------------------

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): string {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

export function encodeFilters(conditions: Conditions): string {
  return toBase64Url(JSON.stringify(conditions));
}

/**
 * The conditions in a `q` value, or null when it isn't one (an old link
 * where `q` was the search text). The shape is checked here; the service
 * validates fields and values.
 */
export function decodeFilters(value: string): Conditions | null {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(fromBase64Url(value));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const group = parsed as Record<string, unknown>;
    if (Array.isArray(group.all) || Array.isArray(group.any)) return parsed as Conditions;
    return null;
  } catch {
    return null;
  }
}

/** A stable text form, for "is this still the saved view?" (key order and empty groups don't count). */
export function canonical(conditions: Conditions): string {
  const sortKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
      );
    }
    return value;
  };
  const items = itemsOf(conditions);
  if (items.length === 0) return "{}";
  return JSON.stringify(sortKeys(conditions));
}

export function hasFilters(conditions: Conditions): boolean {
  return itemsOf(conditions).length > 0;
}

// ---------------------------------------------------------------------------
// Slots: the quick filters
// ---------------------------------------------------------------------------

/** Which top-level condition a quick filter owns. */
export type SlotKey = "status" | "priority" | "team" | "assignee" | "age" | "updated" | "sla" | `custom.${string}`;

/** The slot a condition belongs to, or null if it's an "extra" condition. */
export function slotOf(condition: Condition): SlotKey | null {
  const { field, op } = condition;
  if (field === "status" && (op === "in" || op === "eq")) return "status";
  if (field === "priority" && (op === "in" || op === "eq")) return "priority";
  // Department: one department (with its sub-departments), or "my departments".
  if (field === "team" && (op === "eq" || op === "in")) return "team";
  if (field === "assignee" && (op === "eq" || op === "is_empty")) return "assignee";
  if (field === "created_at" && op === "lt") return "age";
  if (field === "updated_at" && op === "lt") return "updated";
  if (field === "sla_status" && op === "eq") return "sla";
  if (field.startsWith("custom.") && (op === "eq" || op === "contains")) return field as SlotKey;
  return null;
}

export type SplitFilters = {
  /** One condition per quick filter that's set. */
  slots: Partial<Record<SlotKey, Condition>>;
  /** Everything else, as a group for the condition builder. */
  extra: ConditionGroup;
};

/**
 * Split conditions into quick-filter slots and the rest. Only a top-level
 * AND list has slots; with a top-level OR, it all belongs to "+ Filter".
 */
export function splitFilters(conditions: Conditions): SplitFilters {
  if ("any" in conditions) return { slots: {}, extra: conditions };
  const slots: SplitFilters["slots"] = {};
  const extra: ConditionNode[] = [];
  for (const node of conditions.all) {
    const slot = isGroup(node) ? null : slotOf(node);
    if (slot && !slots[slot]) slots[slot] = node as Condition;
    else extra.push(node);
  }
  return { slots, extra: { all: extra } };
}

/** Put slots and the extra group back together into one conditions value. */
export function joinFilters({ slots, extra }: SplitFilters): Conditions {
  const quick = Object.values(slots).filter((c): c is Condition => Boolean(c));
  const more = itemsOf(extra);
  if ("any" in extra && more.length > 0) return quick.length ? { all: [...quick, extra] } : extra;
  return { all: [...quick, ...more] };
}

/** Set or clear (null) one quick filter, keeping everything else. */
export function setSlot(conditions: Conditions, slot: SlotKey, condition: Condition | null): Conditions {
  const split = splitFilters(conditions);
  const slots = { ...split.slots };
  if (condition) slots[slot] = condition;
  else delete slots[slot];
  return joinFilters({ slots, extra: split.extra });
}

/** How many conditions sit in "+ Filter", for its button label. */
export function extraCount(extra: ConditionGroup): number {
  return itemsOf(extra).reduce((n, node) => n + (isGroup(node) ? extraCount(node) : 1), 0);
}

// ---------------------------------------------------------------------------
// Old links: ?view=mine, ?status=open, ?cf.office=berlin and so on
// ---------------------------------------------------------------------------

/** Built-in shared views (migration 0012) the old tab names map to. */
export const BUILTIN_VIEW_IDS = {
  open: "00000000-0000-4000-8000-00000000a001",
  mine: "00000000-0000-4000-8000-00000000a002",
  unassigned: "00000000-0000-4000-8000-00000000a003",
  breaching: "00000000-0000-4000-8000-00000000a004",
} as const;

/**
 * Turn the filter parameters older links use (reports drill-downs, bookmarks)
 * into slots on top of `base`. Unknown values are ignored.
 */
export function fromLegacyParams(
  base: Conditions,
  params: { status?: string; priority?: string; assignee?: string; sla?: string; custom?: Record<string, string> },
  known: { statuses: readonly string[]; priorities: readonly string[]; customTypes: Record<string, string> },
): Conditions {
  let next = base;
  if (params.status && known.statuses.includes(params.status)) next = setSlot(next, "status", { field: "status", op: "in", value: [params.status] });
  if (params.priority && known.priorities.includes(params.priority)) {
    next = setSlot(next, "priority", { field: "priority", op: "in", value: [params.priority] });
  }
  if (params.assignee === "none") next = setSlot(next, "assignee", { field: "assignee", op: "is_empty" });
  else if (params.assignee && /^[0-9a-f-]{36}$/i.test(params.assignee)) {
    next = setSlot(next, "assignee", { field: "assignee", op: "eq", value: params.assignee });
  }
  if (params.sla === "soon") next = setSlot(next, "sla", { field: "sla_status", op: "eq", value: "breaching_soon" });
  if (params.sla === "breached") next = setSlot(next, "sla", { field: "sla_status", op: "eq", value: "breached" });
  for (const [key, value] of Object.entries(params.custom ?? {})) {
    const type = known.customTypes[key];
    if (!type || !value) continue;
    const field = `custom.${key}` as const;
    if (type === "multiselect") next = setSlot(next, field, { field, op: "contains", value });
    else if (type === "checkbox") next = setSlot(next, field, { field, op: "eq", value: value === "true" });
    else next = setSlot(next, field, { field, op: "eq", value });
  }
  return next;
}

/** The Department quick filter's choice for a condition: "mine", a department id, "" (none) or null (only "+ Filter" can show it). */
export function departmentChoice(condition: Condition | undefined): string | null {
  if (!condition) return "";
  const { op, value } = condition;
  const isMine = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v) && "$myTeams" in v;
  if (op === "eq" && typeof value === "string") return value;
  if (op === "in" && Array.isArray(value) && value.length === 1) {
    if (isMine(value[0])) return "mine";
    if (typeof value[0] === "string") return value[0];
  }
  return null;
}

/** The condition for a Department quick-filter choice; sub-departments are included either way. */
export function departmentCondition(choice: string): Condition | null {
  if (!choice) return null;
  return choice === "mine" ? { field: "team", op: "in", value: [{ $myTeams: true }] } : { field: "team", op: "eq", value: choice };
}
