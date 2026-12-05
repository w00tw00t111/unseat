// Workflow conditions: the "If" part of a rule.
//
// One format, used everywhere a rule decides whether a ticket matches:
// workflows, SLA policies (sla_policies.conditions) and the builder UI.
// This file is pure (no database), so it's easy to test and safe to import
// anywhere. The service layer loads the facts (lib/services/workflows.ts,
// loadTicketFacts) and passes them in.
//
// Shape (prod spec Section 13):
//   { "all": [
//       { "field": "category", "op": "eq", "value": "Network" },
//       { "any": [
//           { "field": "subject", "op": "contains", "value": "VPN" },
//           { "field": "custom.affected_app", "op": "eq", "value": "globalprotect" }
//       ]}
//   ]}
//
// Rule 7: every field works here, built-in or custom ("custom.<key>").

import { z } from "zod";
import { AI_STATES, CHANNELS, RESOLVED_BY, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";

// ---------------------------------------------------------------------------
// Operators and value types
// ---------------------------------------------------------------------------

export const OPS = [
  "eq",
  "neq",
  "contains",
  "not_contains",
  "in",
  "not_in",
  "gt",
  "lt",
  "is_empty",
  "is_not_empty",
  "changed_to",
] as const;
export type Op = (typeof OPS)[number];

/** Plain-English operator names for the builder and for error messages. */
export const OP_LABELS: Record<Op, string> = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  not_contains: "does not contain",
  in: "is any of",
  not_in: "is none of",
  gt: "is greater than",
  lt: "is less than",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  changed_to: "changed to",
};

/**
 * How a field's values compare. Every built-in and custom field maps to one:
 * - text: case-insensitive, trimmed ("VPN" contains "vpn")
 * - enum: one value from a fixed list; ordered enums (priority) support gt/lt
 * - number, date: compared as numbers (dates by time; `eq` by calendar day, UTC)
 * - boolean: checkboxes
 * - list: several values (tags, multi-select)
 * - user: a user id (assignee, agent fields)
 */
export const VALUE_TYPES = ["text", "enum", "number", "date", "boolean", "list", "user"] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

/** Which operators make sense for each value type (the builder offers only these). */
export const OPS_BY_TYPE: Record<ValueType, readonly Op[]> = {
  text: ["eq", "neq", "contains", "not_contains", "in", "not_in", "is_empty", "is_not_empty", "changed_to"],
  enum: ["eq", "neq", "in", "not_in", "gt", "lt", "is_empty", "is_not_empty", "changed_to"],
  number: ["eq", "neq", "gt", "lt", "is_empty", "is_not_empty", "changed_to"],
  date: ["eq", "neq", "gt", "lt", "is_empty", "is_not_empty", "changed_to"],
  boolean: ["eq", "neq", "changed_to"],
  list: ["contains", "not_contains", "eq", "in", "not_in", "is_empty", "is_not_empty", "changed_to"],
  user: ["eq", "neq", "in", "not_in", "is_empty", "is_not_empty", "changed_to"],
};

/** Operators that take no value. */
const NO_VALUE_OPS: ReadonlySet<Op> = new Set<Op>(["is_empty", "is_not_empty"]);
/** Operators that take a list of values. */
const LIST_VALUE_OPS: ReadonlySet<Op> = new Set<Op>(["in", "not_in"]);

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const ScalarValue = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);
type ScalarValue = z.infer<typeof ScalarValue>;

export type Condition = {
  /** A built-in field ("priority") or a custom field ("custom.device_type"). */
  field: string;
  op: Op;
  /** Missing for is_empty / is_not_empty; a list for in / not_in (and eq on a list field). */
  value?: ScalarValue | ScalarValue[];
};
export type ConditionGroup = { all: ConditionNode[] } | { any: ConditionNode[] };
export type ConditionNode = Condition | ConditionGroup;
/** A rule's whole "If" part: always a group at the top. */
export type Conditions = ConditionGroup;

/** Groups nest at most this deep (top group = 1). Deeper rules are hard to read. */
export const MAX_GROUP_DEPTH = 3;
/** At most this many single conditions in one rule. */
export const MAX_CONDITIONS = 50;

const ConditionSchema: z.ZodType<Condition> = z.strictObject({
  field: z.string().trim().min(1).max(100),
  op: z.enum(OPS),
  value: z.union([ScalarValue, z.array(ScalarValue).max(100)]).optional(),
});

const NodeSchema: z.ZodType<ConditionNode> = z.lazy(() => z.union([ConditionSchema, GroupSchema]));

const GroupSchema: z.ZodType<ConditionGroup> = z.lazy(() =>
  z.union([z.strictObject({ all: z.array(NodeSchema) }), z.strictObject({ any: z.array(NodeSchema) })]),
);

function isGroup(node: ConditionNode): node is ConditionGroup {
  return "all" in node || "any" in node;
}

function children(group: ConditionGroup): ConditionNode[] {
  return "all" in group ? group.all : group.any;
}

/** Deepest group nesting and number of single conditions. */
function measure(group: ConditionGroup, depth = 1): { depth: number; leaves: number } {
  let deepest = depth;
  let leaves = 0;
  for (const child of children(group)) {
    if (isGroup(child)) {
      const inner = measure(child, depth + 1);
      deepest = Math.max(deepest, inner.depth);
      leaves += inner.leaves;
    } else {
      leaves += 1;
    }
  }
  return { depth: deepest, leaves };
}

/**
 * The conditions schema. `{}` (the database default) means "always matches",
 * the same as `{ "all": [] }`, which suits a default SLA policy.
 */
export const ConditionsSchema: z.ZodType<Conditions, unknown> = z
  .preprocess((raw) => (raw && typeof raw === "object" && Object.keys(raw).length === 0 ? { all: [] } : raw), GroupSchema)
  .superRefine((group, ctx) => {
    const { depth, leaves } = measure(group);
    if (depth > MAX_GROUP_DEPTH) ctx.addIssue({ code: "custom", message: `Groups can nest at most ${MAX_GROUP_DEPTH} deep.` });
    if (leaves > MAX_CONDITIONS) ctx.addIssue({ code: "custom", message: `A rule can have at most ${MAX_CONDITIONS} conditions.` });
  });

/** Conditions that match every ticket. */
export const MATCH_ALL: Conditions = { all: [] };

// ---------------------------------------------------------------------------
// Field catalog: which fields exist and how their values compare
// ---------------------------------------------------------------------------

export type FieldOption = { value: string; label: string };

export type FieldInfo = {
  /** The name used in conditions: "priority" or "custom.device_type". */
  field: string;
  label: string;
  type: ValueType;
  /** For enums: the allowed values, in order. */
  options?: FieldOption[];
  /** Enums whose order means something (low < normal < high < urgent). */
  ordered?: boolean;
  custom: boolean;
  /** Archived custom fields stay valid in old rules but aren't offered for new ones. */
  archived?: boolean;
};

export type FieldCatalog = Record<string, FieldInfo>;

function enumOptions(values: readonly string[]): FieldOption[] {
  return values.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ") }));
}

/** Every built-in ticket field conditions can use. Keys match loadTicketFacts. */
export const BUILTIN_FIELDS: readonly FieldInfo[] = [
  { field: "subject", label: "Subject", type: "text", custom: false },
  { field: "status", label: "Status", type: "enum", options: enumOptions(TICKET_STATUSES), custom: false },
  { field: "priority", label: "Priority", type: "enum", options: enumOptions(TICKET_PRIORITIES), ordered: true, custom: false },
  { field: "category", label: "Category", type: "text", custom: false },
  { field: "tags", label: "Tags", type: "list", custom: false },
  { field: "assignee", label: "Assignee", type: "user", custom: false },
  { field: "requester_email", label: "Requester email", type: "text", custom: false },
  { field: "requester_name", label: "Requester name", type: "text", custom: false },
  { field: "channel", label: "Channel", type: "enum", options: enumOptions(CHANNELS), custom: false },
  { field: "summary", label: "AI summary", type: "text", custom: false },
  { field: "ai_state", label: "AI state", type: "enum", options: enumOptions(AI_STATES), custom: false },
  { field: "resolved_by", label: "Resolved by", type: "enum", options: enumOptions(RESOLVED_BY), custom: false },
  { field: "created_at", label: "Created", type: "date", custom: false },
  { field: "first_response_at", label: "First response", type: "date", custom: false },
  { field: "resolved_at", label: "Resolved", type: "date", custom: false },
  { field: "first_response_breached", label: "First response SLA breached", type: "boolean", custom: false },
  { field: "resolution_breached", label: "Resolution SLA breached", type: "boolean", custom: false },
];

/** The parts of a custom field definition the catalog needs. */
export type CustomFieldDef = {
  key: string;
  label: string;
  type: string;
  options?: FieldOption[];
  archived?: boolean;
};

/** Maps a custom field type (lib/fields) to how its values compare. */
export function valueTypeForFieldType(fieldType: string): ValueType {
  switch (fieldType) {
    case "number":
    case "decimal":
      return "number";
    case "date":
      return "date";
    case "checkbox":
      return "boolean";
    case "dropdown":
      return "enum";
    case "multiselect":
      return "list";
    case "agent":
      return "user";
    default:
      // text, paragraph, url, and anything added later
      return "text";
  }
}

/** Built-in fields plus the given custom fields (archived ones included). */
export function buildFieldCatalog(customDefs: readonly CustomFieldDef[]): FieldCatalog {
  const catalog: FieldCatalog = {};
  for (const info of BUILTIN_FIELDS) catalog[info.field] = info;
  for (const def of customDefs) {
    const field = `custom.${def.key}`;
    catalog[field] = {
      field,
      label: def.label,
      type: valueTypeForFieldType(def.type),
      options: def.options && def.options.length ? def.options : undefined,
      custom: true,
      archived: def.archived || undefined,
    };
  }
  return catalog;
}

// ---------------------------------------------------------------------------
// Validation: does a rule make sense for these fields?
// ---------------------------------------------------------------------------

export type ConditionIssue = { path: string; message: string };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Why a single value doesn't fit the field, or null when it does. */
function checkScalar(info: FieldInfo, value: unknown): string | null {
  if (value === null || value === undefined || value === "") return "Enter a value.";
  switch (info.type) {
    case "number":
      return toNumber(value) === null ? "Enter a number." : null;
    case "date":
      return typeof value === "string" && ISO_DATE.test(value.trim()) && toTime(value) !== null ? null : "Enter a date (YYYY-MM-DD).";
    case "boolean":
      return typeof value === "boolean" || value === "true" || value === "false" ? null : "Choose yes or no.";
    case "user":
      return typeof value === "string" && UUID.test(value) ? null : "Choose a person.";
    case "enum":
      if (typeof value !== "string") return "Choose a value.";
      if (info.options && !info.options.some((o) => o.value.toLowerCase() === value.trim().toLowerCase())) {
        return `"${value}" isn't one of the options for ${info.label}.`;
      }
      return null;
    case "list":
    case "text":
      return typeof value === "string" || typeof value === "number" ? null : "Enter text.";
  }
}

/**
 * Checks fields, operators and values against the catalog. Returns one issue
 * per problem (empty when the rule is fine). Paths look like "all.1.any.0".
 */
export function validateConditions(conditions: Conditions, catalog: FieldCatalog): ConditionIssue[] {
  const issues: ConditionIssue[] = [];
  const walk = (group: ConditionGroup, path: string) => {
    const key = "all" in group ? "all" : "any";
    children(group).forEach((node, index) => {
      const here = `${path}${path ? "." : ""}${key}.${index}`;
      if (isGroup(node)) return walk(node, here);
      const info = catalog[node.field];
      if (!info) return issues.push({ path: here, message: `Unknown field "${node.field}".` });
      if (!OPS_BY_TYPE[info.type].includes(node.op)) {
        return issues.push({ path: here, message: `"${OP_LABELS[node.op]}" doesn't work with ${info.label}.` });
      }
      if ((node.op === "gt" || node.op === "lt") && info.type === "enum" && !info.ordered) {
        return issues.push({ path: here, message: `${info.label} has no order, so "${OP_LABELS[node.op]}" doesn't work.` });
      }
      if (NO_VALUE_OPS.has(node.op)) return;
      if (node.op === "changed_to" && node.value === undefined) return; // "changed at all"
      // in / not_in take a list; so does "is" on a list field (the same set of values).
      if (LIST_VALUE_OPS.has(node.op) || (info.type === "list" && node.op === "eq")) {
        if (!Array.isArray(node.value) || node.value.length === 0) {
          return issues.push({ path: here, message: "Choose at least one value." });
        }
        for (const item of node.value) {
          const problem = checkScalar(info.type === "list" ? { ...info, type: "text" } : info, item);
          if (problem) return issues.push({ path: here, message: problem });
        }
        return;
      }
      if (Array.isArray(node.value)) return issues.push({ path: here, message: "Enter a single value." });
      const problem = checkScalar(info.type === "list" ? { ...info, type: "text" } : info, node.value);
      if (problem) issues.push({ path: here, message: problem });
    });
  };
  walk(conditions, "");
  return issues;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/** A ticket's current values by field name, plus how to compare them. */
export type TicketFacts = {
  values: Record<string, unknown>;
  catalog: FieldCatalog;
};

/** What an update changed, by field name (for changed_to). */
export type FieldChanges = Record<string, { from: unknown; to: unknown }>;

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toTime(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === "string" && value.trim() !== "") {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return null;
}

function toDay(value: unknown): string | null {
  const t = toTime(value);
  return t === null ? null : new Date(t).toISOString().slice(0, 10);
}

function toBool(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

function toText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().toLowerCase();
  return text === "" ? null : text;
}

function toList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(toText).filter((v): v is string => v !== null);
  const single = toText(value);
  return single === null ? [] : [single];
}

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "") || (Array.isArray(value) && value.length === 0);
}

/** Does the ticket's value equal the condition's value, for this type? */
function equals(info: FieldInfo, fact: unknown, wanted: unknown): boolean {
  switch (info.type) {
    case "number": {
      const a = toNumber(fact);
      const b = toNumber(wanted);
      return a !== null && b !== null && a === b;
    }
    case "date": {
      const a = toDay(fact);
      return a !== null && a === toDay(wanted);
    }
    case "boolean": {
      // An unset checkbox counts as "no".
      return (toBool(fact) ?? false) === toBool(wanted);
    }
    case "list": {
      // Same set of values, in any order.
      const a = new Set(toList(fact));
      const b = new Set(toList(wanted));
      return a.size === b.size && [...a].every((v) => b.has(v));
    }
    default: {
      const a = toText(fact);
      return a !== null && a === toText(wanted);
    }
  }
}

/** For ordered enums, a value's position; for numbers and dates, the number. */
function rank(info: FieldInfo, value: unknown): number | null {
  if (info.type === "number") return toNumber(value);
  if (info.type === "date") return toTime(value);
  if (info.type === "enum" && info.ordered && info.options) {
    const text = toText(value);
    const index = info.options.findIndex((o) => o.value.toLowerCase() === text);
    return index === -1 ? null : index;
  }
  return null;
}

function wantedList(value: Condition["value"]): unknown[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}

/** Fields not in the catalog (e.g. a deleted custom field) compare as empty text. */
function infoFor(catalog: FieldCatalog, field: string): FieldInfo {
  return catalog[field] ?? { field, label: field, type: "text", custom: field.startsWith("custom.") };
}

function evaluateCondition(condition: Condition, facts: TicketFacts, changes: FieldChanges | undefined): boolean {
  const info = infoFor(facts.catalog, condition.field);
  const known = condition.field in facts.catalog;
  const fact = known ? facts.values[condition.field] : undefined;
  const { op, value } = condition;

  switch (op) {
    case "is_empty":
      return isEmpty(fact);
    case "is_not_empty":
      return !isEmpty(fact);
    case "eq":
      return equals(info, fact, value);
    case "neq":
      return !equals(info, fact, value);
    case "contains":
      if (info.type === "list") return toText(value) !== null && toList(fact).includes(toText(value)!);
      return toText(value) !== null && (toText(fact) ?? "").includes(toText(value)!);
    case "not_contains":
      if (info.type === "list") return toText(value) === null || !toList(fact).includes(toText(value)!);
      return toText(value) === null || !(toText(fact) ?? "").includes(toText(value)!);
    case "in":
    case "not_in": {
      const options = wantedList(value);
      const hit =
        info.type === "list"
          ? toList(fact).some((item) => options.some((o) => toText(o) === item)) // any overlap
          : options.some((o) => equals(info, fact, o));
      return op === "in" ? hit : !hit;
    }
    case "gt":
    case "lt": {
      const a = rank(info, fact);
      const b = rank(info, value);
      if (a === null || b === null) return false;
      return op === "gt" ? a > b : a < b;
    }
    case "changed_to": {
      const change = changes?.[condition.field];
      if (!change) return false;
      if (value === undefined) return true; // "changed at all"
      if (info.type === "list") {
        // A tag or option was just added.
        const wanted = toText(value);
        return wanted !== null && toList(change.to).includes(wanted) && !toList(change.from).includes(wanted);
      }
      return equals(info, change.to, value);
    }
  }
}

function evaluateNode(node: ConditionNode, facts: TicketFacts, changes: FieldChanges | undefined): boolean {
  if (!isGroup(node)) return evaluateCondition(node, facts, changes);
  // An empty group puts no limits on the ticket, so it matches.
  if ("all" in node) return node.all.every((child) => evaluateNode(child, facts, changes));
  return node.any.length === 0 || node.any.some((child) => evaluateNode(child, facts, changes));
}

/**
 * True when the ticket matches. `changes` (what an update just changed) is
 * only needed for changed_to; without it, changed_to never matches.
 */
export function evaluateConditions(conditions: Conditions, facts: TicketFacts, changes?: FieldChanges): boolean {
  return evaluateNode(conditions, facts, changes);
}

/** Every field name a rule mentions (to load only what's needed, or to explain a match). */
export function fieldsUsed(conditions: Conditions): string[] {
  const found = new Set<string>();
  const walk = (group: ConditionGroup) => {
    for (const node of children(group)) {
      if (isGroup(node)) walk(node);
      else found.add(node.field);
    }
  };
  walk(conditions);
  return [...found];
}
