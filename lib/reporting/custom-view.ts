// Builds the SQL for reporting.ticket_custom and reporting_pii.ticket_custom:
// one row per ticket, one typed column per custom field (docs/reporting-views.md).
//
// Why generated SQL: Power BI and other BI tools want real columns with real
// types, not a jsonb blob. The field rules make this safe to generate: a key
// and a type never change and fields are archived, never deleted. So the
// column list only ever grows, which is exactly what `create or replace view`
// allows (it can add columns at the end, never drop, rename or retype them).
//
// Two rules keep existing Power BI models working:
// - Columns are ordered by when the field was created (then id), never by its
//   display position, so a new field always lands at the end.
// - A field marked "Personal data" (sensitive) keeps its column in both views.
//   The default view shows null in it (same type), the PII view the value.
//   Flipping the flag only changes expressions, never columns.
//
// Pure: no database. The service in lib/services/reporting-views.ts runs it.

import { createHash } from "node:crypto";
import type { FIELD_TYPES } from "@/lib/db/schema/enums";

export type CustomViewField = {
  id: string;
  key: string;
  type: (typeof FIELD_TYPES)[number];
  sensitive: boolean;
  createdAt: Date | string;
};

export type TicketCustomViewSql = {
  /** Run in order, in one transaction. */
  statements: string[];
  /** Stored in each view's comment so drift can be spotted later. */
  hash: string;
  /** The view comment, `unseat:fields:<hash>`. */
  comment: string;
  /** Every generated column after ticket_id and ticket_number, in order. */
  columns: { name: string; type: string; fieldKey: string }[];
};

/**
 * Bump when the generated SQL changes shape, so the self-heal rebuilds views
 * made by an older version of this file even when no field changed.
 */
const BUILDER_VERSION = 1;

/** The database check on field keys. Anything else never reaches the SQL. */
const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/** Postgres silently cuts identifiers longer than this, which could make duplicates. */
const MAX_IDENTIFIER = 63;

export const VIEW_NAMES = { reporting: "reporting.ticket_custom", pii: "reporting_pii.ticket_custom" } as const;

export const COMMENT_PREFIX = "unseat:fields:";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
// Years 1000-9999, months 01-12, days 01-31. Days past the month's end
// (2026-02-30) are caught by the round-trip check in dateExpr.
const DATE_PATTERN = "^[1-9][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$";
// Whole numbers that always fit in bigint (18 digits is below 9.2e18).
const BIGINT_PATTERN = "^-?[0-9]{1,18}$";

type Column = { suffix: string; type: string; expr: (k: string) => string };

// Each expression reads one key from tickets.custom. Every cast sits inside a
// nested CASE: Postgres evaluates CASE branches in order, but may evaluate
// the two sides of an AND in any order, so a check joined with AND wouldn't
// reliably stop a bad cast. A stored value that doesn't fit becomes null.
const value = (k: string) => `t.custom -> '${k}'`;
const text = (k: string) => `t.custom ->> '${k}'`;
const isType = (k: string, jsonType: string) => `jsonb_typeof(${value(k)}) = '${jsonType}'`;

const stringExpr = (k: string) => `case when ${isType(k, "string")} then ${text(k)} end`;

const uuidExpr = (k: string) =>
  `case when ${isType(k, "string")} then case when ${text(k)} ~ '${UUID_PATTERN}' then (${text(k)})::uuid end end`;

const dateExpr = (k: string) =>
  `case when ${isType(k, "string")} then case when ${text(k)} ~ '${DATE_PATTERN}' then ` +
  `case when to_char((left(${text(k)}, 8) || '01')::date + (right(${text(k)}, 2)::int - 1), 'YYYY-MM-DD') = ${text(k)} ` +
  `then (${text(k)})::date end end end`;

/** The current label of one option of this field, looked up at query time so renames show up without a rebuild. */
const optionLabel = (k: string, valueSql: string) =>
  `(select o ->> 'label' from public.field_definitions f ` +
  `cross join lateral jsonb_array_elements(case when jsonb_typeof(f.options) = 'array' then f.options else '[]'::jsonb end) o ` +
  `where f.entity = 'ticket' and f.key = '${k}' and o ->> 'value' = ${valueSql} limit 1)`;

const COLUMNS: Record<CustomViewField["type"], Column[]> = {
  text: [{ suffix: "", type: "text", expr: stringExpr }],
  url: [{ suffix: "", type: "text", expr: stringExpr }],
  paragraph: [{ suffix: "", type: "text", expr: stringExpr }],
  number: [
    {
      suffix: "",
      type: "bigint",
      expr: (k) => `case when ${isType(k, "number")} then case when ${text(k)} ~ '${BIGINT_PATTERN}' then (${text(k)})::bigint end end`,
    },
  ],
  decimal: [{ suffix: "", type: "numeric", expr: (k) => `case when ${isType(k, "number")} then (${text(k)})::numeric end` }],
  checkbox: [{ suffix: "", type: "boolean", expr: (k) => `case when ${isType(k, "boolean")} then (${text(k)})::boolean end` }],
  date: [{ suffix: "", type: "date", expr: dateExpr }],
  dropdown: [
    { suffix: "", type: "text", expr: stringExpr },
    { suffix: "_label", type: "text", expr: (k) => `case when ${isType(k, "string")} then ${optionLabel(k, text(k))} end` },
  ],
  multiselect: [
    {
      suffix: "",
      type: "text",
      // Labels in stored order, joined with "; ". Use custom_fields_flat to slice by one option.
      expr: (k) =>
        `case when ${isType(k, "array")} then (select string_agg(coalesce(${optionLabel(k, "e.value")}, e.value), '; ' order by e.ord) ` +
        `from jsonb_array_elements_text(${value(k)}) with ordinality as e(value, ord)) end`,
    },
  ],
  agent: [
    { suffix: "", type: "uuid", expr: uuidExpr },
    { suffix: "_name", type: "text", expr: (k) => `(select u.name from public.users u where u.id = (${uuidExpr(k)}))` },
  ],
};

/** Creation order: the only order that never changes for existing fields. */
function byCreation(a: CustomViewField, b: CustomViewField): number {
  const at = new Date(a.createdAt).getTime();
  const bt = new Date(b.createdAt).getTime();
  if (at !== bt) return at - bt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * A column name that's free and fits Postgres's limit. Clashes are rare
 * (a dropdown "a" makes cf_a_label, and so would a field keyed "a_label");
 * the later field gets a _2 suffix. Earlier fields keep their names because
 * fields are processed in creation order, so names are stable forever.
 */
function uniqueColumn(base: string, taken: Set<string>): string {
  let name = base.slice(0, MAX_IDENTIFIER);
  for (let n = 2; taken.has(name); n++) {
    const suffix = `_${n}`;
    name = base.slice(0, MAX_IDENTIFIER - suffix.length) + suffix;
  }
  taken.add(name);
  return name;
}

/** sha256 of what decides the views' SQL: field keys, types, flags and order. */
export function ticketCustomHash(fields: CustomViewField[]): string {
  const sorted = [...fields].sort(byCreation);
  const shape = { v: BUILDER_VERSION, fields: sorted.map((f) => [f.key, f.type, f.sensitive]) };
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex");
}

export function buildTicketCustomViewSql(fields: CustomViewField[]): TicketCustomViewSql {
  const sorted = [...fields].sort(byCreation);
  const taken = new Set(["ticket_id", "ticket_number"]);
  const columns: TicketCustomViewSql["columns"] = [];
  const plain: string[] = [];
  const pii: string[] = [];

  for (const field of sorted) {
    // Keys are checked by the database too; this keeps the SQL safe even if
    // a row was edited by hand.
    if (!KEY_PATTERN.test(field.key)) throw new Error(`Field key ${JSON.stringify(field.key)} isn't a valid key`);
    const parts = COLUMNS[field.type];
    if (!parts) throw new Error(`Unknown field type ${JSON.stringify(field.type)}`);
    for (const part of parts) {
      const name = uniqueColumn(`cf_${field.key}${part.suffix}`, taken);
      const real = `(${part.expr(field.key)})::${part.type} as ${name}`;
      columns.push({ name, type: part.type, fieldKey: field.key });
      pii.push(real);
      plain.push(field.sensitive ? `null::${part.type} as ${name}` : real);
    }
  }

  const hash = ticketCustomHash(sorted);
  const comment = `${COMMENT_PREFIX}${hash}`;
  const view = (name: string, cols: string[]) =>
    [`create or replace view ${name} as`, `select t.id as ticket_id, t.number as ticket_number${cols.map((c) => `,\n       ${c}`).join("")}`, `from public.tickets t`].join(
      "\n",
    );

  return {
    statements: [
      view(VIEW_NAMES.reporting, plain),
      `comment on view ${VIEW_NAMES.reporting} is '${comment}'`,
      view(VIEW_NAMES.pii, pii),
      `comment on view ${VIEW_NAMES.pii} is '${comment}'`,
    ],
    hash,
    comment,
    columns,
  };
}
