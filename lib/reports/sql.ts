// SQL building blocks shared by the report queries in lib/services/reports.ts.
//
// Everything a user picks (field keys, filter values, the time zone) goes
// into SQL as a bound parameter, never pasted in as text. Only fixed
// fragments written here (column names, keywords) are part of the SQL itself.

import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import { seesAllTickets, teamSubtreeSql, ticketAccessWhere } from "@/lib/auth/ticket-access";
import { tickets } from "@/lib/db/schema";
import { DONE_STATUSES, OPEN_STATUSES } from "@/lib/reports/metrics";
import { ValidationFailed } from "@/lib/errors";
import { OTHER_GROUP } from "@/lib/reports/groups";
import { BUILT_IN_GROUP_LABELS } from "@/lib/reports/group-options";
import { BUILTIN_FIELDS } from "@/lib/workflows/conditions";

/** A custom field as the reports see it. */
export type ReportField = {
  key: string;
  label: string;
  type: string;
  /** `parent` is set on a dependent field's options: the parent option's value. */
  options: { value: string; label: string; parent?: string }[];
  archived: boolean;
  /** For a dependent dropdown: the key of the field it depends on (Make for Model). */
  dependsOn?: string | null;
};

/**
 * A dependent field's options, labelled with their whole chain ("Toyota ›
 * Corolla", and "Toyota › Corolla › Blue" a level down), so a breakdown by
 * Model or Color reads on its own. Values don't change, only labels.
 */
export function chainOptions(def: ReportField, fields: ReportField[]): { value: string; label: string }[] {
  const labelOf = (field: ReportField, value: string, depth: number): string => {
    const option = field.options.find((o) => o.value === value);
    if (!option) return value;
    const parentField = field.dependsOn ? fields.find((f) => f.key === field.dependsOn) : undefined;
    // Three levels at most (the fields service enforces it); the depth check only guards against a loop.
    if (!parentField || option.parent === undefined || depth >= 3) return option.label;
    if (!parentField.options.some((o) => o.value === option.parent)) return option.label;
    return `${labelOf(parentField, option.parent, depth + 1)} › ${option.label}`;
  };
  if (!def.dependsOn) return def.options;
  return def.options.map((o) => ({ value: o.value, label: labelOf(def, o.value, 0) }));
}

/** The field filters every report takes (the date range is separate). */
export type FieldFilters = {
  status?: string[];
  priority?: string[];
  category?: string[];
  assigneeId?: string[];
  channel?: string[];
  /** Department (team) ids, sub-departments included; "none" = tickets with no department. */
  team?: string[];
  tag?: string;
  custom?: Record<string, string | string[] | number | boolean>;
  /**
   * Runbook task tickets: left out unless asked for. true = only tasks, "any"
   * = tasks and everything else. Tasks are a runbook's internal steps, not
   * requests, so by default they don't count as tickets.
   */
  isRunbookTask?: boolean | "any";
  /** The kind or state of the runbook a ticket belongs to (its runbook ticket or one of its tasks). */
  runbookKind?: string[];
  runbookState?: string[];
  /** How the ticket came to exist (email, agent, runbook, intake form...). */
  createdVia?: string[];
  confidential?: boolean;
  /** A task's own due time: past due and still open, set at all, or not set. */
  due?: "overdue" | "set" | "none";
  /**
   * Merged tickets are duplicates, not separate issues, so every ticket
   * metric leaves them out unless this is on (raw inbound volume).
   */
  includeMerged?: boolean;
  /** "Is merged": only merged tickets, or only tickets that aren't. Overrides includeMerged. */
  isMerged?: boolean;
};

/** A ticket merged into another one, on tickets aliased "t". */
export const IS_MERGED = sql`(t.merged_into_id is not null)`;

/**
 * Which tickets count for a ticket metric, as far as merging goes: an
 * explicit "Is merged" filter, else everything with "Include merged
 * tickets", else only tickets that aren't merged.
 */
export function mergedTicketFilter(f: FieldFilters): SQL {
  if (f.isMerged === true) return IS_MERGED;
  if (f.isMerged === false || !f.includeMerged) return sql`not ${IS_MERGED}`;
  return sql`true`;
}

/**
 * The same for metrics that count events which really happened on a ticket
 * before it was merged (SLA breaches, merges themselves): merged tickets
 * stay in unless "Is merged" says otherwise.
 */
export function mergedEventFilter(f: FieldFilters): SQL {
  return f.isMerged === undefined ? sql`true` : mergedTicketFilter(f);
}

/** How fieldFilters treats merged tickets: as tickets (left out by default), as events (kept), or not at all. */
export type MergedMode = "tickets" | "events" | "none";

/** A Postgres text[] built from parameters (drizzle would spread a JS array). */
export function textArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`array[]::text[]`;
  return sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;
}

export type Range = { from: string; to: string };

/** from <= column < to. */
export const inRange = (r: Range, column: SQL) => sql`(${column} >= ${r.from}::timestamptz and ${column} < ${r.to}::timestamptz)`;

/** Ticket statuses, on tickets aliased "t". */
export const IS_OPEN = sql`t.status = any(${textArray(OPEN_STATUSES)})`;
export const IS_DONE = sql`t.status = any(${textArray(DONE_STATUSES)})`;

/** A runbook task ticket (not the runbook ticket itself), on tickets aliased "t". */
export const IS_RUNBOOK_TASK = sql`(t.runbook_id is not null and t.task_key is not null)`;
export const NOT_RUNBOOK_TASK = sql`not ${IS_RUNBOOK_TASK}`;

/** A task past its due time and not done yet, on tickets aliased "t". */
export const IS_OVERDUE = sql`(t.due_at < now() and not ${IS_DONE})`;

/** A column of the runbook the ticket aliased "t" belongs to (empty for other tickets). */
const runbookColumn = (column: "kind" | "state") => sql`(select rk.${sql.raw(column)} from runbooks rk where rk.id = t.runbook_id)`;

/** A public reply written by a person (not the AI) on the ticket with this id. */
export const agentPublicReply = (ticketId: SQL) => sql`exists (
  select 1 from messages m
  where m.ticket_id = ${ticketId} and m.direction = 'out' and m.visibility = 'public' and m.author_type = 'agent')`;

/**
 * Only the tickets this person may see (their departments, plus tickets
 * assigned to or shared with them; admins see all), as a condition on
 * tickets aliased "t". The access rule is written for the unaliased tickets
 * table, so it runs in a subquery on the same row.
 */
export function ticketScope(actor: Actor): SQL {
  if (seesAllTickets(actor)) return sql`true`;
  return sql`exists (select 1 from ${tickets} where ${tickets.id} = t.id and ${ticketAccessWhere(actor)})`;
}

/**
 * The field filters as one SQL condition on tickets aliased "t". Each metric
 * applies the date range to its own timestamp (see lib/reports/metrics.ts).
 */
export function fieldFilters(f: FieldFilters, fields: ReportField[], merged: MergedMode = "tickets"): SQL {
  const parts: SQL[] = [sql`true`];
  if (merged === "tickets") parts.push(mergedTicketFilter(f));
  else if (merged === "events") parts.push(mergedEventFilter(f));
  // A runbook's task tickets are its internal steps; the runbook ticket itself is the request and still counts.
  if (f.isRunbookTask === true) parts.push(IS_RUNBOOK_TASK);
  else if (f.isRunbookTask !== "any") parts.push(NOT_RUNBOOK_TASK);
  if (f.runbookKind?.length) parts.push(sql`${runbookColumn("kind")} = any(${textArray(f.runbookKind)})`);
  if (f.runbookState?.length) parts.push(sql`${runbookColumn("state")} = any(${textArray(f.runbookState)})`);
  if (f.createdVia?.length) parts.push(sql`t.created_via = any(${textArray(f.createdVia)})`);
  if (f.confidential !== undefined) parts.push(sql`t.confidential = ${f.confidential}`);
  if (f.due === "overdue") parts.push(IS_OVERDUE);
  else if (f.due === "set") parts.push(sql`t.due_at is not null`);
  else if (f.due === "none") parts.push(sql`t.due_at is null`);
  if (f.status?.length) parts.push(sql`t.status = any(${textArray(f.status)})`);
  if (f.priority?.length) parts.push(sql`t.priority = any(${textArray(f.priority)})`);
  if (f.category?.length) parts.push(sql`t.category = any(${textArray(f.category)})`);
  if (f.channel?.length) parts.push(sql`t.channel = any(${textArray(f.channel)})`);
  if (f.tag) parts.push(sql`${f.tag.toLowerCase()} = any(t.tags)`);
  if (f.team?.length) {
    // A department includes its sub-departments.
    const ids = f.team.filter((id) => id !== "none");
    const either: SQL[] = [];
    if (ids.length) either.push(sql`t.team_id in ${teamSubtreeSql(ids)}`);
    if (f.team.includes("none")) either.push(sql`t.team_id is null`);
    parts.push(sql`(${sql.join(either, sql` or `)})`);
  }
  if (f.assigneeId?.length) {
    const ids = f.assigneeId.filter((id) => id !== "none");
    const either: SQL[] = [];
    if (ids.length) either.push(sql`t.assignee_id::text = any(${textArray(ids)})`);
    if (f.assigneeId.includes("none")) either.push(sql`t.assignee_id is null`);
    parts.push(sql`(${sql.join(either, sql` or `)})`);
  }
  for (const [key, raw] of Object.entries(f.custom ?? {})) {
    const def = fields.find((d) => d.key === key);
    if (!def) throw new ValidationFailed({ [`custom.${key}`]: "There is no custom field with this key" });
    const values = (Array.isArray(raw) ? raw : [raw]).map(String);
    parts.push(
      def.type === "multiselect"
        ? // Any chosen value matches: the jsonb array contains one of them.
          sql`(jsonb_typeof(t.custom -> ${key}) = 'array' and t.custom -> ${key} ?| ${textArray(values)})`
        : sql`(t.custom ->> ${key}) = any(${textArray(values)})`,
    );
  }
  return sql.join(parts, sql` and `);
}

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

/** Built-in fields the reports can group by (custom fields are "custom.<key>"), and their labels. */
export { BUILT_IN_GROUPS, BUILT_IN_GROUP_LABELS } from "@/lib/reports/group-options";

/** "Created via" labels, the same ones the inbox filters and workflow conditions show. */
const CREATED_VIA_OPTIONS = BUILTIN_FIELDS.find((f) => f.field === "created_via")?.options ?? [];

/** Custom field types that make no sense as groups (every value is unique prose). */
const UNGROUPABLE_TYPES = new Set(["paragraph"]);

/** How a group's raw value becomes a label once the rows are back. */
export type GroupLabelling =
  | { kind: "none" }
  | { kind: "title" } // status, priority, channel: "pending" → "Pending"
  | { kind: "raw" }
  | { kind: "user"; emptyLabel: string } // assignee and agent fields: user id → name
  | { kind: "team" } // department id → "IT › Network"
  | { kind: "options"; options: { value: string; label: string }[] }
  | { kind: "checkbox" }
  | { kind: "month" }; // date fields, grouped by month: "2026-11" → "Nov 2026"

export type GroupSpec = {
  /** A lateral source that yields one row "grp(g)" per group value of ticket t. */
  source: SQL;
  label: string;
  labelling: GroupLabelling;
  /** Set when one ticket can count in several rows, so the rows add up to more than the total. */
  note?: string;
};

/**
 * The SQL and labels for grouping tickets by any field (Rule 7). The time
 * zone decides which month a due time falls in.
 */
export function groupSpec(groupBy: string, fields: ReportField[], timeZone = "UTC"): GroupSpec {
  if (groupBy === "none") return { source: sql`(select null::text) grp(g)`, label: "All tickets", labelling: { kind: "none" } };
  if (groupBy === "tag") {
    return {
      // A ticket counts once under each of its tags; no tags counts as "(none)".
      source: sql`unnest(case when cardinality(t.tags) > 0 then t.tags else array[null]::text[] end) grp(g)`,
      label: BUILT_IN_GROUP_LABELS.tag,
      labelling: { kind: "raw" },
    };
  }
  if (groupBy === "team") {
    return {
      // A ticket counts under its department and every department above it,
      // so "IT" includes "IT › Network". No department counts as "(none)".
      // UNION (not UNION ALL) stops the walk even if the tree had a loop.
      source: sql`(with recursive up(id) as (
          select t.team_id
          union
          select tm.parent_id from teams tm join up on tm.id = up.id where tm.parent_id is not null
        ) select id::text from up) grp(g)`,
      label: BUILT_IN_GROUP_LABELS.team,
      labelling: { kind: "team" },
      note: "A ticket counts under its department and each parent department, so the rows add up to more than the total.",
    };
  }
  if (groupBy === "assignee") {
    return { source: sql`(select t.assignee_id::text) grp(g)`, label: BUILT_IN_GROUP_LABELS.assignee, labelling: { kind: "user", emptyLabel: "Unassigned" } };
  }
  if (groupBy === "status" || groupBy === "priority" || groupBy === "channel" || groupBy === "category") {
    const column = { status: sql`t.status`, priority: sql`t.priority`, channel: sql`t.channel`, category: sql`t.category` }[groupBy];
    return {
      source: sql`(select ${column}::text) grp(g)`,
      label: BUILT_IN_GROUP_LABELS[groupBy],
      labelling: groupBy === "category" ? { kind: "raw" } : { kind: "title" },
    };
  }
  if (groupBy === "runbook_kind" || groupBy === "runbook_state") {
    const column = runbookColumn(groupBy === "runbook_kind" ? "kind" : "state");
    return { source: sql`(select ${column}::text) grp(g)`, label: BUILT_IN_GROUP_LABELS[groupBy], labelling: { kind: "title" } };
  }
  if (groupBy === "created_via") {
    return { source: sql`(select t.created_via::text) grp(g)`, label: BUILT_IN_GROUP_LABELS.created_via, labelling: { kind: "options", options: CREATED_VIA_OPTIONS } };
  }
  if (groupBy === "confidential" || groupBy === "is_runbook_task" || groupBy === "is_merged") {
    const value = groupBy === "confidential" ? sql`t.confidential` : groupBy === "is_merged" ? IS_MERGED : IS_RUNBOOK_TASK;
    return { source: sql`(select (${value})::text) grp(g)`, label: BUILT_IN_GROUP_LABELS[groupBy], labelling: { kind: "checkbox" } };
  }
  if (groupBy === "due") {
    // By the month the task is due in, in the organisation's time zone; no due time counts as "(none)".
    return {
      source: sql`(select to_char(t.due_at at time zone ${timeZone}, 'YYYY-MM')) grp(g)`,
      label: BUILT_IN_GROUP_LABELS.due,
      labelling: { kind: "month" },
    };
  }
  if (groupBy.startsWith("custom.")) {
    const key = groupBy.slice("custom.".length);
    const def = fields.find((d) => d.key === key);
    if (!def) throw new ValidationFailed({ groupBy: "There is no custom field with this key" });
    if (UNGROUPABLE_TYPES.has(def.type)) throw new ValidationFailed({ groupBy: "Long text fields can't be used as groups" });
    switch (def.type) {
      case "multiselect":
        return {
          // A ticket counts once under each chosen value.
          source: sql`jsonb_array_elements_text(case when jsonb_typeof(t.custom -> ${key}) = 'array' and jsonb_array_length(t.custom -> ${key}) > 0
              then t.custom -> ${key} else '[null]'::jsonb end) grp(g)`,
          label: def.label,
          labelling: { kind: "options", options: def.options },
        };
      case "date":
        // Dates are stored as YYYY-MM-DD; group them by month.
        return {
          source: sql`(select case when (t.custom ->> ${key}) ~ '^\\d{4}-\\d{2}' then left(t.custom ->> ${key}, 7) end) grp(g)`,
          label: def.label,
          labelling: { kind: "month" },
        };
      case "agent":
        return { source: sql`(select t.custom ->> ${key}) grp(g)`, label: def.label, labelling: { kind: "user", emptyLabel: "(none)" } };
      case "checkbox":
        return { source: sql`(select t.custom ->> ${key}) grp(g)`, label: def.label, labelling: { kind: "checkbox" } };
      default:
        return {
          source: sql`(select t.custom ->> ${key}) grp(g)`,
          label: def.label,
          labelling: def.options.length ? { kind: "options", options: chainOptions(def, fields) } : { kind: "raw" },
        };
    }
  }
  throw new ValidationFailed({ groupBy: "Group by a built-in field or custom.<key>" });
}

export { OTHER_GROUP };

/**
 * The group value expression, optionally folding everything outside `keep`
 * into OTHER_GROUP (done in SQL, so medians of "Other" are real medians).
 */
export function groupValue(keep?: { values: string[]; includeNull: boolean }): SQL {
  if (!keep) return sql`grp.g`;
  const kept = sql`(grp.g = any(${textArray(keep.values)})${keep.includeNull ? sql` or grp.g is null` : sql``})`;
  return sql`case when ${kept} then grp.g else ${OTHER_GROUP} end`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The label for one group value. `users` maps user ids to names. */
export function labelFor(value: string | null, labelling: GroupLabelling, users: Map<string, string>, teams: Map<string, string> = new Map()): string {
  if (labelling.kind === "none") return "All tickets";
  if (value === OTHER_GROUP) return "Other";
  if (value === null) return labelling.kind === "user" ? labelling.emptyLabel : "(none)";
  switch (labelling.kind) {
    case "title":
      return value.charAt(0).toUpperCase() + value.slice(1);
    case "user":
      return users.get(value) ?? "Unknown user";
    case "team":
      return teams.get(value) ?? "Unknown department";
    case "options":
      return labelling.options.find((o) => o.value === value)?.label ?? value;
    case "checkbox":
      return value === "true" ? "Yes" : value === "false" ? "No" : value;
    case "month": {
      const [y, m] = value.split("-").map(Number);
      return MONTHS[m - 1] ? `${MONTHS[m - 1]} ${y}` : value;
    }
    default:
      return value;
  }
}
