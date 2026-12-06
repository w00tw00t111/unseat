// The field plan for a merge: which value each field of the primary ticket
// ends up with when other tickets are merged into it.
//
// Pure (no database), so the merge preview, the merge itself and the unit
// tests all apply exactly the same rules. The service loads the tickets and
// field definitions, calls planMerge, and applies `patch` through the normal
// ticket update so validation and events are shared.
//
// The rules, per field (the primary wins unless a rule says otherwise):
// - priority: the highest of all tickets, because the merged-in issue may be
//   more urgent and its SLA should tighten;
// - status: the primary's, except a resolved primary reopens when a merged-in
//   ticket is still being worked (that issue isn't resolved);
// - assignee: the primary's; if it has none, the first secondary's assignee
//   who can see the primary;
// - department (team): the primary's;
// - category and single-value custom fields: the primary's, or the first
//   non-empty value from a secondary (oldest first) when the primary's is empty;
// - multiselect custom fields: the union of options that still exist;
// - dependent dropdowns (Make > Model > Color): the whole chain comes from one
//   ticket, never a Make from one and a Model from another;
// - archived fields: never filled from a secondary (callers pass active fields only).
//
// The agent can override any row by naming the ticket whose value to take.

import { TICKET_PRIORITIES, type TICKET_STATUSES } from "@/lib/db/schema/enums";
import { clearInvalidChildren } from "@/lib/fields/chain";
import { valueSchema, type FieldDefForSchema } from "@/lib/fields/schema";

type Status = (typeof TICKET_STATUSES)[number];
type Priority = (typeof TICKET_PRIORITIES)[number];

/** Tags are capped at this many per ticket (the same limit as tickets.update). */
export const MAX_TAGS = 30;

/** The facts about one ticket the plan needs. */
export type PlanTicket = {
  number: number;
  status: Status;
  priority: Priority;
  category: string | null;
  assigneeId: string | null;
  teamId: string | null;
  tags: string[];
  custom: Record<string, unknown>;
};

export type PlanInput = {
  primary: PlanTicket;
  /** Oldest first: "the first non-empty secondary" means the oldest one. */
  secondaries: PlanTicket[];
  /** Active custom ticket fields, in display order. */
  defs: FieldDefForSchema[];
  /** Agents among the secondaries' assignees who may see the primary. */
  assigneesWhoSeePrimary: ReadonlySet<string>;
  /** The agent's overrides: row field -> the ticket number whose value to take. */
  choices?: Record<string, number>;
};

/** Built-in rows use these field names; custom rows use "custom.<key>" (a chain uses its top field's key). */
export type BuiltInField = "status" | "priority" | "assignee" | "team" | "category";

export type PlanRow = {
  field: string;
  label: string;
  kind: "builtin" | "custom" | "multiselect" | "chain";
  /** For a chain: its field keys, top first. */
  members?: string[];
  /** Each ticket's value, primary first. A chain's value is an object of its members. */
  values: { number: number; value: unknown }[];
  /** The ticket whose value is the default, or null when the default is computed (a union, or "open"). */
  defaultNumber: number | null;
  /** The ticket the agent chose, if they overrode the default. */
  chosenNumber: number | null;
  /** The value the primary ends up with. */
  value: unknown;
  /** Why the default is what it is, for the preview. */
  reason: string;
};

/** What changes on the primary. Only fields that change are present; null clears. */
export type PlanPatch = {
  status?: Status;
  priority?: Priority;
  category?: string | null;
  assigneeId?: string | null;
  teamId?: string;
  custom?: Record<string, unknown>;
};

export type MergePlan = {
  rows: PlanRow[];
  patch: PlanPatch;
  tags: { next: string[]; added: string[]; dropped: string[] };
  /** Choices that name no row, or a ticket that isn't part of the merge. */
  badChoices: string[];
};

const ACTIVE: ReadonlySet<Status> = new Set(["new", "open", "pending"]);

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** A stored value that is still valid for the field, or undefined (options get removed over time). */
function validValue(def: FieldDefForSchema, value: unknown): unknown {
  if (isEmpty(value)) return undefined;
  if (def.type === "multiselect" && Array.isArray(value)) {
    const options = new Set(def.options.map((o) => o.value));
    const kept = [...new Set(value.filter((v): v is string => typeof v === "string" && options.has(v)))];
    return kept.length ? kept : undefined;
  }
  return valueSchema(def).safeParse(value).success ? value : undefined;
}

/** The chain each active field belongs to: its top-most active ancestor's key. */
function chainRoots(defs: FieldDefForSchema[]): Map<string, string> {
  const byKey = new Map(defs.filter((d) => !d.archived).map((d) => [d.key, d]));
  const roots = new Map<string, string>();
  for (const def of byKey.values()) {
    let current = def;
    const seen = new Set<string>();
    while (current.dependsOn && byKey.has(current.dependsOn) && !seen.has(current.key)) {
      seen.add(current.key);
      current = byKey.get(current.dependsOn)!;
    }
    roots.set(def.key, current.key);
  }
  return roots;
}

/** One ticket's chain values, cleaned: invalid options dropped, and children that don't fit their parent dropped. */
function chainValue(defs: FieldDefForSchema[], members: string[], custom: Record<string, unknown>): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  for (const key of members) {
    const def = defs.find((d) => d.key === key)!;
    const value = validValue(def, custom[key]);
    if (value !== undefined) raw[key] = value;
  }
  const { values } = clearInvalidChildren(defs, raw);
  return Object.fromEntries(members.map((key) => [key, values[key] ?? null]));
}

export function planMerge(input: PlanInput): MergePlan {
  const { primary, secondaries } = input;
  const all = [primary, ...secondaries];
  const numbers = new Set(all.map((t) => t.number));
  // A copy: a chain member's choice is filed under the chain's top field below.
  const choices: Record<string, number> = { ...input.choices };
  const rows: PlanRow[] = [];

  /** The agent's choice for a row, if it names a ticket in the merge. */
  const choiceFor = (field: string): PlanTicket | null => {
    const number = choices[field];
    return number === undefined ? null : (all.find((t) => t.number === number) ?? null);
  };

  /** Adds a row when any secondary's value differs from the primary's. */
  const addRow = (row: Omit<PlanRow, "chosenNumber" | "value">, valueOf: (t: PlanTicket) => unknown, defaultValue: unknown) => {
    if (!row.values.some((v) => !same(v.value, row.values[0].value))) return;
    const chosen = choiceFor(row.field);
    rows.push({ ...row, chosenNumber: chosen?.number ?? null, value: chosen ? valueOf(chosen) : defaultValue });
  };

  // --- Built-in fields --------------------------------------------------

  const rank = (p: Priority) => TICKET_PRIORITIES.indexOf(p);
  const highest = all.reduce((best, t) => (rank(t.priority) > rank(best.priority) ? t : best), primary);
  addRow(
    { field: "priority", label: "Priority", kind: "builtin", values: all.map((t) => ({ number: t.number, value: t.priority })), defaultNumber: highest.number, reason: "Highest of all tickets" },
    (t) => t.priority,
    highest.priority,
  );

  const reopen = primary.status === "resolved" && secondaries.some((t) => ACTIVE.has(t.status));
  addRow(
    {
      field: "status",
      label: "Status",
      kind: "builtin",
      values: all.map((t) => ({ number: t.number, value: t.status })),
      defaultNumber: reopen ? null : primary.number,
      reason: reopen ? "Reopened: a merged ticket is still open" : "Primary ticket's",
    },
    (t) => t.status,
    reopen ? "open" : primary.status,
  );

  const fallbackAssignee = primary.assigneeId ? null : secondaries.find((t) => t.assigneeId && input.assigneesWhoSeePrimary.has(t.assigneeId));
  addRow(
    {
      field: "assignee",
      label: "Assignee",
      kind: "builtin",
      values: all.map((t) => ({ number: t.number, value: t.assigneeId })),
      defaultNumber: (fallbackAssignee ?? primary).number,
      reason: fallbackAssignee ? "Primary is unassigned" : "Primary ticket's",
    },
    (t) => t.assigneeId,
    (fallbackAssignee ?? primary).assigneeId,
  );

  addRow(
    { field: "team", label: "Department", kind: "builtin", values: all.map((t) => ({ number: t.number, value: t.teamId })), defaultNumber: primary.number, reason: "Primary ticket's" },
    (t) => t.teamId,
    primary.teamId,
  );

  const categorySource = primary.category ? primary : (secondaries.find((t) => t.category) ?? primary);
  addRow(
    {
      field: "category",
      label: "Category",
      kind: "builtin",
      values: all.map((t) => ({ number: t.number, value: t.category })),
      defaultNumber: categorySource.number,
      reason: categorySource === primary ? "Primary ticket's" : "Primary had none",
    },
    (t) => t.category,
    categorySource.category,
  );

  // --- Custom fields ----------------------------------------------------

  const defs = input.defs.filter((d) => !d.archived);
  const roots = chainRoots(defs);
  const chains = new Map<string, string[]>();
  for (const def of defs) {
    const root = roots.get(def.key)!;
    chains.set(root, [...(chains.get(root) ?? []), def.key]);
  }

  for (const def of defs) {
    const root = roots.get(def.key)!;
    if (root !== def.key) continue; // handled with its chain
    const members = chains.get(root)!;
    const field = `custom.${def.key}`;

    if (members.length > 1) {
      // A dependent chain moves as one unit, from one ticket.
      const ordered = [def.key, ...members.filter((k) => k !== def.key)];
      // Chosen by any member's row name: the preview shows one row per chain.
      for (const key of ordered.slice(1)) {
        if (choices[`custom.${key}`] !== undefined) choices[field] ??= choices[`custom.${key}`];
      }
      const valueOf = (t: PlanTicket) => chainValue(defs, ordered, t.custom);
      const source = isEmpty(valueOf(primary)[def.key]) ? (secondaries.find((t) => !isEmpty(valueOf(t)[def.key])) ?? primary) : primary;
      addRow(
        {
          field,
          label: ordered.map((k) => defs.find((d) => d.key === k)!.label).join(" › "),
          kind: "chain",
          members: ordered,
          values: all.map((t) => ({ number: t.number, value: valueOf(t) })),
          defaultNumber: source.number,
          reason: source === primary ? "Primary ticket's" : "Primary had none",
        },
        valueOf,
        valueOf(source),
      );
      continue;
    }

    const valueOf = (t: PlanTicket) => validValue(def, t.custom[def.key]) ?? null;
    if (def.type === "multiselect") {
      const union = [...new Set(all.flatMap((t) => (valueOf(t) as string[] | null) ?? []))];
      addRow(
        { field, label: def.label, kind: "multiselect", values: all.map((t) => ({ number: t.number, value: valueOf(t) })), defaultNumber: null, reason: "All options combined" },
        valueOf,
        union.length ? union : null,
      );
      continue;
    }
    const source = isEmpty(valueOf(primary)) ? (secondaries.find((t) => !isEmpty(valueOf(t))) ?? primary) : primary;
    addRow(
      {
        field,
        label: def.label,
        kind: "custom",
        values: all.map((t) => ({ number: t.number, value: valueOf(t) })),
        defaultNumber: source.number,
        reason: source === primary ? "Primary ticket's" : "Primary had none",
      },
      valueOf,
      valueOf(source),
    );
  }

  // --- The patch: only what changes on the primary ------------------------

  const patch: PlanPatch = {};
  const custom: Record<string, unknown> = {};
  for (const row of rows) {
    if (row.kind === "chain") {
      const next = row.value as Record<string, unknown>;
      for (const key of row.members!) {
        if (!same(primary.custom[key], next[key])) custom[key] = next[key] ?? null;
      }
      continue;
    }
    if (row.field.startsWith("custom.")) {
      const key = row.field.slice("custom.".length);
      if (!same(primary.custom[key], row.value)) custom[key] = row.value ?? null;
      continue;
    }
    switch (row.field as BuiltInField) {
      case "priority":
        if (row.value !== primary.priority) patch.priority = row.value as Priority;
        break;
      case "status":
        if (row.value !== primary.status) patch.status = row.value as Status;
        break;
      case "assignee":
        if (row.value !== primary.assigneeId) patch.assigneeId = row.value as string | null;
        break;
      case "team":
        // A ticket without a team can't be given "no team" by update; only a real team is applied.
        if (row.value !== primary.teamId && row.value) patch.teamId = row.value as string;
        break;
      case "category":
        if ((row.value ?? null) !== primary.category) patch.category = (row.value as string | null) ?? null;
        break;
    }
  }
  if (Object.keys(custom).length) patch.custom = custom;

  // --- Tags: union, the primary's first, capped ---------------------------

  const union = [...new Set(all.flatMap((t) => t.tags.map((tag) => tag.toLowerCase())))];
  const own = [...new Set(primary.tags.map((tag) => tag.toLowerCase()))];
  const extra = union.filter((tag) => !own.includes(tag));
  const room = Math.max(0, MAX_TAGS - own.length);
  const added = extra.slice(0, room);
  const tags = { next: [...own, ...added], added, dropped: extra.slice(room) };

  // A choice must name a row that exists (a chain's row by any of its fields) and a ticket in the merge.
  const rowFields = new Set(rows.flatMap((r) => [r.field, ...(r.members ?? []).map((k) => `custom.${k}`)]));
  const badChoices = Object.entries(input.choices ?? {})
    .filter(([field, number]) => !rowFields.has(field) || !numbers.has(number))
    .map(([field]) => field);

  return { rows, patch, tags, badChoices };
}
