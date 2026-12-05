// SQL building blocks shared by the report queries in lib/services/reports.ts.
//
// Everything a user picks (field keys, filter values, the time zone) goes
// into SQL as a bound parameter, never pasted in as text. Only fixed
// fragments written here (column names, keywords) are part of the SQL itself.

import { sql, type SQL } from "drizzle-orm";
import { DONE_STATUSES, OPEN_STATUSES } from "@/lib/reports/metrics";
import { ValidationFailed } from "@/lib/errors";
import { OTHER_GROUP } from "@/lib/reports/groups";

/** A custom field as the reports see it. */
export type ReportField = {
  key: string;
  label: string;
  type: string;
  options: { value: string; label: string }[];
  archived: boolean;
};

/** The field filters every report takes (the date range is separate). */
export type FieldFilters = {
  status?: string[];
  priority?: string[];
  category?: string[];
  assigneeId?: string[];
  channel?: string[];
  tag?: string;
  custom?: Record<string, string | string[] | number | boolean>;
};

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

/** A public reply written by a person (not the AI) on the ticket with this id. */
export const agentPublicReply = (ticketId: SQL) => sql`exists (
  select 1 from messages m
  where m.ticket_id = ${ticketId} and m.direction = 'out' and m.visibility = 'public' and m.author_type = 'agent')`;

/**
 * The field filters as one SQL condition on tickets aliased "t". Each metric
 * applies the date range to its own timestamp (see lib/reports/metrics.ts).
 */
export function fieldFilters(f: FieldFilters, fields: ReportField[]): SQL {
  const parts: SQL[] = [sql`true`];
  if (f.status?.length) parts.push(sql`t.status = any(${textArray(f.status)})`);
  if (f.priority?.length) parts.push(sql`t.priority = any(${textArray(f.priority)})`);
  if (f.category?.length) parts.push(sql`t.category = any(${textArray(f.category)})`);
  if (f.channel?.length) parts.push(sql`t.channel = any(${textArray(f.channel)})`);
  if (f.tag) parts.push(sql`${f.tag.toLowerCase()} = any(t.tags)`);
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

/** Built-in fields the reports can group by; custom fields are "custom.<key>". */
export const BUILT_IN_GROUPS = ["status", "priority", "category", "assignee", "channel", "tag"] as const;

export const BUILT_IN_GROUP_LABELS: Record<(typeof BUILT_IN_GROUPS)[number], string> = {
  status: "Status",
  priority: "Priority",
  category: "Category",
  assignee: "Assignee",
  channel: "Channel",
  tag: "Tag",
};

/** Custom field types that make no sense as groups (every value is unique prose). */
const UNGROUPABLE_TYPES = new Set(["paragraph"]);

/** How a group's raw value becomes a label once the rows are back. */
export type GroupLabelling =
  | { kind: "none" }
  | { kind: "title" } // status, priority, channel: "pending" → "Pending"
  | { kind: "raw" }
  | { kind: "user"; emptyLabel: string } // assignee and agent fields: user id → name
  | { kind: "options"; options: { value: string; label: string }[] }
  | { kind: "checkbox" }
  | { kind: "month" }; // date fields, grouped by month: "2026-11" → "Nov 2026"

export type GroupSpec = {
  /** A lateral source that yields one row "grp(g)" per group value of ticket t. */
  source: SQL;
  label: string;
  labelling: GroupLabelling;
};

/** The SQL and labels for grouping tickets by any field (Rule 7). */
export function groupSpec(groupBy: string, fields: ReportField[]): GroupSpec {
  if (groupBy === "none") return { source: sql`(select null::text) grp(g)`, label: "All tickets", labelling: { kind: "none" } };
  if (groupBy === "tag") {
    return {
      // A ticket counts once under each of its tags; no tags counts as "(none)".
      source: sql`unnest(case when cardinality(t.tags) > 0 then t.tags else array[null]::text[] end) grp(g)`,
      label: BUILT_IN_GROUP_LABELS.tag,
      labelling: { kind: "raw" },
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
          labelling: def.options.length ? { kind: "options", options: def.options } : { kind: "raw" },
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
export function labelFor(value: string | null, labelling: GroupLabelling, users: Map<string, string>): string {
  if (labelling.kind === "none") return "All tickets";
  if (value === OTHER_GROUP) return "Other";
  if (value === null) return labelling.kind === "user" ? labelling.emptyLabel : "(none)";
  switch (labelling.kind) {
    case "title":
      return value.charAt(0).toUpperCase() + value.slice(1);
    case "user":
      return users.get(value) ?? "Unknown user";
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
