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
import {
  AI_STATES,
  CHANNELS,
  RESOLVED_BY,
  RUNBOOK_KINDS,
  RUNBOOK_STATES,
  TICKET_LINK_TYPES,
  TICKET_ORIGINS,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
} from "@/lib/db/schema/enums";
import type { SlaStatus } from "./sla-status";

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
 * - team: a department id; a condition on a department also matches its
 *   sub-departments ("department is IT" includes IT › Network)
 */
export const VALUE_TYPES = ["text", "enum", "number", "date", "boolean", "list", "user", "team"] as const;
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
  team: ["eq", "neq", "in", "not_in", "is_empty", "is_not_empty", "changed_to"],
};

/** Operators that take no value. */
const NO_VALUE_OPS: ReadonlySet<Op> = new Set<Op>(["is_empty", "is_not_empty"]);
/** Operators that take a list of values. */
const LIST_VALUE_OPS: ReadonlySet<Op> = new Set<Op>(["in", "not_in"]);

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

/**
 * Values that mean something different for each look at the tickets, so a
 * saved view or rule never freezes them:
 * - { "$me": true }: the person looking (an agent's own tickets). For the
 *   system, workflows and the AI it's nobody, so it matches no one.
 * - { "$daysAgo": 30 }: the time exactly 30 days before now, for dates
 *   ("created before 30 days ago" = older than 30 days).
 * - { "$myTeams": true }: the departments of the person looking (and, like
 *   every department condition, their sub-departments). Used inside "is any
 *   of" / "is none of" on the department field.
 */
export type ValueToken = { $me: true } | { $daysAgo: number } | { $myTeams: true };
/** Up to ten years back. */
export const MAX_DAYS_AGO = 3650;

const TokenValue = z.union([
  z.strictObject({ $me: z.literal(true) }),
  z.strictObject({ $daysAgo: z.number().int().min(0).max(MAX_DAYS_AGO) }),
  z.strictObject({ $myTeams: z.literal(true) }),
]);

const ScalarValue = z.union([z.string().max(500), z.number(), z.boolean(), z.null(), TokenValue]);
type ScalarValue = z.infer<typeof ScalarValue>;

export function isToken(value: unknown): value is ValueToken {
  return typeof value === "object" && value !== null && !Array.isArray(value) && ("$me" in value || "$daysAgo" in value || "$myTeams" in value);
}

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
  /** For the department field: every department (archived ones too) and its parent, for roll-up. */
  parents?: Readonly<Record<string, string | null>>;
};

/** A department as the catalog needs it. */
export type TeamNode = { id: string; parentId: string | null; label: string; archived: boolean };

export type FieldCatalog = Record<string, FieldInfo>;

const CREATED_VIA_LABELS: Record<(typeof TICKET_ORIGINS)[number], string> = {
  email: "Email",
  agent: "An agent",
  api: "The API",
  split: "Split from a ticket",
  clone: "Cloned from a ticket",
  runbook: "A runbook",
  intake_form: "The HR intake form",
};

/** How each link type reads in the "Link types" condition. */
export const LINK_TYPE_LABELS: Record<(typeof TICKET_LINK_TYPES)[number], string> = {
  parent_of: "Parent of",
  merged_into: "Merged into",
  split_from: "Split from",
  cloned_from: "Cloned from",
  duplicate_of: "Duplicate of",
  related: "Related to",
};

function enumOptions(values: readonly string[]): FieldOption[] {
  return values.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ") }));
}

/**
 * Fields a condition can read but a rule can't watch change: "Last updated"
 * moves with every change, and the SLA status moves with the clock. The
 * workflow engine leaves them out of "what changed", and "changed to" on
 * them is refused. The runbook fields and "Created via" are the same: they
 * never change on the ticket itself (a runbook's state lives on the runbook,
 * and runbook.* triggers cover its changes). "Is merged" and the link types
 * change only through merge, unmerge and the links panel, never as a field
 * edit, and the ticket.merged trigger covers merges.
 */
export const WATCH_ONLY_FIELDS: ReadonlySet<string> = new Set([
  "updated_at",
  "sla_status",
  "runbook_kind",
  "runbook_state",
  "is_runbook_task",
  "created_via",
  "is_merged",
  "link_type",
]);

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
  { field: "updated_at", label: "Last updated", type: "date", custom: false }, // see WATCH_ONLY_FIELDS
  // Called "Department" in the app; matches sub-departments too (roll-up).
  { field: "team", label: "Department", type: "team", custom: false },
  { field: "first_response_at", label: "First response", type: "date", custom: false },
  { field: "resolved_at", label: "Resolved", type: "date", custom: false },
  { field: "first_response_breached", label: "First response SLA breached", type: "boolean", custom: false },
  { field: "resolution_breached", label: "Resolution SLA breached", type: "boolean", custom: false },
  // Where the ticket stands against its SLA right now (lib/workflows/sla-status.ts).
  {
    field: "sla_status",
    label: "SLA",
    type: "enum",
    options: [
      { value: "on_track", label: "On track" },
      { value: "breaching_soon", label: "Breaching soon" },
      { value: "breached", label: "Breached" },
      { value: "met", label: "Met" },
    ] satisfies { value: SlaStatus; label: string }[],
    custom: false,
  },
  // HR Runbooks (v1.2). The kind and state come from the runbook the ticket
  // belongs to (the runbook ticket or one of its tasks); empty otherwise.
  { field: "runbook_kind", label: "Runbook kind", type: "enum", options: enumOptions(RUNBOOK_KINDS), custom: false },
  { field: "runbook_state", label: "Runbook state", type: "enum", options: enumOptions(RUNBOOK_STATES), custom: false },
  { field: "is_runbook_task", label: "Is runbook task", type: "boolean", custom: false },
  {
    field: "created_via",
    label: "Created via",
    type: "enum",
    options: TICKET_ORIGINS.map((value) => ({ value, label: CREATED_VIA_LABELS[value] })),
    custom: false,
  },
  { field: "confidential", label: "Confidential", type: "boolean", custom: false },
  { field: "due_at", label: "Due", type: "date", custom: false },
  // Merge, split and clone (v1.3). A merged ticket is a closed duplicate that
  // points at the ticket it was merged into.
  { field: "is_merged", label: "Is merged", type: "boolean", custom: false },
  // Every type of active link the ticket has, whichever end of the link it is
  // on, so "has a Duplicate of link" is "Link types contains Duplicate of".
  {
    field: "link_type",
    label: "Link types",
    type: "list",
    options: TICKET_LINK_TYPES.map((value) => ({ value, label: LINK_TYPE_LABELS[value] })),
    custom: false,
  },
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

/**
 * Built-in fields plus the given custom fields (archived ones included).
 * `teams` (in tree order) gives the department field its options (active
 * departments) and its tree for roll-up.
 */
export function buildFieldCatalog(customDefs: readonly CustomFieldDef[], teams: readonly TeamNode[] = []): FieldCatalog {
  const catalog: FieldCatalog = {};
  for (const info of BUILTIN_FIELDS) catalog[info.field] = info;
  catalog.team = {
    ...catalog.team,
    options: teams.filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.label })),
    parents: Object.fromEntries(teams.map((t) => [t.id.toLowerCase(), t.parentId?.toLowerCase() ?? null])),
  };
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
  if (isToken(value)) {
    if ("$me" in value) return info.type === "user" ? null : `"Me" only works with people fields.`;
    if ("$myTeams" in value) return info.type === "team" ? null : `"My departments" only works with the department field.`;
    return info.type === "date" ? null : `"Days ago" only works with dates.`;
  }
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
    case "team":
      if (typeof value !== "string" || !UUID.test(value)) return "Choose a department.";
      return info.parents && !(value.toLowerCase() in info.parents) ? "That department doesn't exist." : null;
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
      if (node.op === "changed_to" && WATCH_ONLY_FIELDS.has(node.field)) {
        return issues.push({ path: here, message: `${info.label} isn't something a rule can watch change.` });
      }
      if (node.op === "changed_to" && node.value === undefined) return; // "changed at all"
      // "Changed to me" or "changed to 30 days ago" would mean nothing stable.
      if (node.op === "changed_to" && (isToken(node.value) || (Array.isArray(node.value) && node.value.some(isToken)))) {
        return issues.push({ path: here, message: `"${OP_LABELS[node.op]}" needs a fixed value.` });
      }
      const myTeams = isToken(node.value) ? "$myTeams" in node.value : Array.isArray(node.value) && node.value.some((v) => isToken(v) && "$myTeams" in v);
      if (myTeams && node.op !== "in" && node.op !== "not_in") {
        return issues.push({ path: here, message: `"My departments" works with "is any of" and "is none of".` });
      }
      if (isToken(node.value) && "$daysAgo" in node.value && !["eq", "neq", "gt", "lt"].includes(node.op)) {
        return issues.push({ path: here, message: `"Days ago" works with is, is not, before and after.` });
      }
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

// Value helpers, shared with the SQL compiler (conditions-sql.ts) so both read values the same way.
export function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * The date formats conditions understand: a date ("2026-12-05", what date
 * fields and the date picker hold), or a date and time with its offset
 * ("2026-12-05T09:30:00.000Z", what ticket times look like). Anything else
 * counts as no date. Formats without an offset would be read in the
 * server's own timezone, so the same rule could match differently on
 * another install, and the database couldn't read them the same way.
 */
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-](\d{2}):(\d{2})))?$/;
/** Years 1 to 9999, as milliseconds. */
const EARLIEST = -62135596800000; // 0001-01-01T00:00:00Z
const LATEST = 253402300799999; // 9999-12-31T23:59:59.999Z

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function toTime(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === "number") return Number.isFinite(value) && value >= EARLIEST && value <= LATEST ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  const m = ISO_DATE_TIME.exec(text);
  if (!m) return null;
  const [, year, month, day, hour, minute, second, offsetHours, offsetMinutes] = m.map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (m[4] !== undefined && (hour > 23 || minute > 59 || (m[6] !== undefined && second > 59))) return null;
  if (m[7] !== undefined && (offsetHours > 14 || offsetMinutes > 59)) return null;
  const t = Date.parse(text);
  return Number.isNaN(t) ? null : t;
}

export function toDay(value: unknown): string | null {
  const t = toTime(value);
  return t === null ? null : new Date(t).toISOString().slice(0, 10);
}

export function toBool(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

export function toText(value: unknown): string | null {
  // Only plain values have text: a list or an object stored where text was
  // expected counts as nothing, rather than as JavaScript's "a,b" or "[object Object]".
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return null;
  const text = String(value).trim().toLowerCase();
  return text === "" ? null : text;
}

export function toList(value: unknown): string[] {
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

/**
 * A department and every department above it, lower-case ids, nearest first.
 * A condition on IT matches a ticket in IT › Network because IT is in
 * Network's chain. Stops at a loop rather than spinning.
 */
export function teamChain(info: FieldInfo, teamId: unknown): string[] {
  if (typeof teamId !== "string" || teamId.trim() === "") return [];
  const chain: string[] = [];
  let current: string | null | undefined = teamId.trim().toLowerCase();
  while (current && !chain.includes(current)) {
    chain.push(current);
    current = info.parents?.[current];
  }
  return chain;
}

/** The department field: matches the department or anything below it. */
function evaluateTeamCondition(info: FieldInfo, condition: Condition, fact: unknown, changes: FieldChanges | undefined): boolean {
  const { op, value } = condition;
  const wanted = wantedList(value)
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim().toLowerCase());
  const within = (teamId: unknown) => {
    const chain = teamChain(info, teamId);
    return wanted.some((w) => chain.includes(w));
  };
  switch (op) {
    case "is_empty":
      return isEmpty(fact);
    case "is_not_empty":
      return !isEmpty(fact);
    case "eq":
    case "in":
      return within(fact);
    case "neq":
    case "not_in":
      return !within(fact);
    case "changed_to": {
      const change = changes?.[condition.field];
      if (!change) return false;
      if (value === undefined) return true; // "changed at all"
      // Moved into the department (or below it) from outside it.
      return within(change.to) && !within(change.from);
    }
    default:
      return false;
  }
}

function evaluateCondition(condition: Condition, facts: TicketFacts, changes: FieldChanges | undefined): boolean {
  const info = infoFor(facts.catalog, condition.field);
  const known = condition.field in facts.catalog;
  const fact = known ? facts.values[condition.field] : undefined;
  const { op, value } = condition;
  if (info.type === "team") return evaluateTeamCondition(info, condition, fact, changes);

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

/** Who is looking and when, for the "$me", "$myTeams" and "$daysAgo" tokens. */
export type EvaluationContext = {
  /** The person looking (a user actor's id); null or missing means nobody. */
  me?: string | null;
  /** The departments the person looking is in (not their sub-departments: roll-up adds those). */
  myTeams?: readonly string[];
  /** Defaults to the current time. */
  now?: Date;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** One value with its token replaced; "$myTeams" becomes several values. */
function resolveValue(value: ScalarValue, me: string | null, myTeams: readonly string[], now: Date): ScalarValue[] {
  if (!isToken(value)) return [value];
  if ("$me" in value) return [me];
  if ("$myTeams" in value) return [...myTeams];
  return [new Date(now.getTime() - value.$daysAgo * DAY_MS).toISOString()];
}

/**
 * The same conditions with every token replaced by a plain value, for this
 * person at this time. Both the JS evaluator and the SQL compiler
 * (conditions-sql.ts) start from this, so they read tokens the same way.
 */
export function resolveTokens(conditions: Conditions, context: EvaluationContext = {}): Conditions {
  const me = context.me ?? null;
  const myTeams = context.myTeams ?? [];
  const now = context.now ?? new Date();
  const walk = (group: ConditionGroup): ConditionGroup => {
    const mapped = children(group).map((node): ConditionNode => {
      if (isGroup(node)) return walk(node);
      if (node.value === undefined) return node;
      if (Array.isArray(node.value)) return { ...node, value: node.value.flatMap((v) => resolveValue(v, me, myTeams, now)) };
      // "$myTeams" stands for a list even where one value was expected.
      const resolved = resolveValue(node.value, me, myTeams, now);
      const value = isToken(node.value) && "$myTeams" in node.value ? resolved : resolved[0];
      return { ...node, value };
    });
    return "all" in group ? { all: mapped } : { any: mapped };
  };
  return walk(conditions);
}

/**
 * True when the ticket matches. `changes` (what an update just changed) is
 * only needed for changed_to; without it, changed_to never matches.
 * `context` says who "$me" is and when "now" is; without it, "$me" is nobody.
 */
export function evaluateConditions(
  conditions: Conditions,
  facts: TicketFacts,
  changes?: FieldChanges,
  context?: EvaluationContext,
): boolean {
  return evaluateNode(resolveTokens(conditions, context), facts, changes);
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
