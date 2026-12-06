// Conditions as a SQL where-clause on `tickets`, so a saved view can find
// every matching ticket (and count them) in one query instead of checking
// tickets one by one in JavaScript.
//
// It must give exactly the same answer as evaluateConditions (conditions.ts).
// A test runs both over the same tickets and compares (conditions-sql.db.test.ts).
// To keep them together:
// - tokens ("$me", "$daysAgo") are resolved by the same resolveTokens();
// - the values a condition compares against are normalised in TypeScript
//   with the same helpers the JS evaluator uses (toText, toDay, ...), and
//   only the result goes to Postgres, always as a bound parameter;
// - the ticket's own value is normalised in SQL the way those helpers would:
//   text trimmed and lower-cased, empty text as nothing, numbers and dates
//   read only from the formats toNumber and toTime accept;
// - every single condition is true or false, never NULL, so "is not" and
//   "none of" treat a missing value exactly as the JS side does.
//
// Custom field keys are bound as parameters too (custom -> $1), never pasted
// into the SQL.

import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { runbooks, ticketLinks, tickets, users } from "@/lib/db/schema";
import {
  resolveTokens,
  teamChain,
  toBool,
  toDay,
  toList,
  toNumber,
  toText,
  toTime,
  type Condition,
  type ConditionGroup,
  type ConditionNode,
  type Conditions,
  type EvaluationContext,
  type FieldCatalog,
  type FieldInfo,
} from "./conditions";

const TRUE = sql`true`;
const FALSE = sql`false`;
/** Never NULL: SQL's "unknown" would turn "not" upside down. */
const yes = (expr: SQL) => sql`coalesce(${expr}, false)`;

// ---------------------------------------------------------------------------
// SLA status, the SQL twin of slaStatusOf (sla-status.ts)
// ---------------------------------------------------------------------------

/** The ticket's SLA status as text ('on_track', ...), or NULL. Same rules as slaStatusOf. */
export function slaStatusSql(now: Date): SQL {
  const at = sql`${now.toISOString()}::timestamptz`;
  const paused = sql`(${tickets.slaPausedAt} is not null)`;
  const firstOpen = sql`(${tickets.firstResponseAt} is null)`;
  const resolutionOpen = sql`(${tickets.status} not in ('resolved', 'closed'))`;
  const breached = sql`(${firstOpen} and (${tickets.firstResponseBreached} or (not ${paused} and ${yes(sql`${tickets.firstResponseDueAt} <= ${at}`)})))
    or (${resolutionOpen} and (${tickets.resolutionBreached} or (not ${paused} and ${yes(sql`${tickets.resolutionDueAt} <= ${at}`)})))`;
  const soon = sql`not ${paused} and (
    (${firstOpen} and not ${tickets.firstResponseBreached} and ${yes(sql`${tickets.firstResponseWarnAt} <= ${at} and ${tickets.firstResponseDueAt} > ${at}`)})
    or (${resolutionOpen} and not ${tickets.resolutionBreached} and ${yes(sql`${tickets.resolutionWarnAt} <= ${at} and ${tickets.resolutionDueAt} > ${at}`)}))`;
  const openWithTarget = sql`((${firstOpen} and ${tickets.firstResponseDueAt} is not null)
    or (${resolutionOpen} and ${tickets.resolutionDueAt} is not null))`;
  const metOnTime = sql`(${yes(sql`${tickets.firstResponseAt} <= ${tickets.firstResponseDueAt}`)}
    or (not ${resolutionOpen} and ${yes(sql`${tickets.resolvedAt} <= ${tickets.resolutionDueAt}`)}))`;
  return sql`(case
    when ${breached} then 'breached'
    when ${soon} then 'breaching_soon'
    when not ${paused} and ${openWithTarget} then 'on_track'
    when not ${openWithTarget} and ${metOnTime} then 'met'
  end)`;
}

// ---------------------------------------------------------------------------
// Where each field's value comes from
// ---------------------------------------------------------------------------

/** A field's value in SQL, in the shape its type needs. */
type Source =
  | { kind: "missing" } // not in the catalog: always empty, like the JS side
  | { kind: "text"; expr: SQL } // free text: trimmed and lower-cased before comparing
  | { kind: "canonical"; expr: SQL } // enums and ids the app always stores lower-case and trimmed: compared as they are
  | { kind: "time"; expr: SQL } // timestamptz column, cut to milliseconds like a JS Date
  | { kind: "bool"; expr: SQL } // boolean column, never NULL
  | { kind: "tags" } // tickets.tags
  | { kind: "links" } // the types of the ticket's active links (ticket_links), held to their values by the app
  | { kind: "custom"; key: string }; // tickets.custom -> key, any JSON

function builtinSource(field: string, now: Date): Source | null {
  const text = (column: AnyColumn | SQL): Source => ({ kind: "text", expr: sql`${column}` });
  // Already in toText's form (lower-case, no spaces, never ""): the same
  // comparison without the work. Status and priority are held to their
  // values by database checks, ids are uuids, and the SLA status is worked
  // out right here.
  const canonical = (column: AnyColumn | SQL): Source => ({ kind: "canonical", expr: sql`${column}` });
  const time = (column: AnyColumn): Source => ({ kind: "time", expr: sql`date_trunc('milliseconds', ${column})` });
  switch (field) {
    case "subject":
      return text(tickets.subject);
    case "status":
      return canonical(tickets.status);
    case "priority":
      return canonical(tickets.priority);
    case "category":
      return text(tickets.category);
    case "summary":
      return text(tickets.summary);
    // Only the app's code keeps these three tidy (no database check), so they're read like free text.
    case "channel":
      return text(tickets.channel);
    case "ai_state":
      return text(tickets.aiState);
    case "resolved_by":
      return text(tickets.resolvedBy);
    case "assignee":
      return canonical(sql`${tickets.assigneeId}::text`);
    case "requester_email":
      return text(sql`(select ${users.email} from ${users} where ${users.id} = ${tickets.requesterId})`);
    case "requester_name":
      return text(sql`(select ${users.name} from ${users} where ${users.id} = ${tickets.requesterId})`);
    case "sla_status":
      return canonical(slaStatusSql(now));
    case "tags":
      return { kind: "tags" };
    case "created_at":
      return time(tickets.createdAt);
    case "updated_at":
      return time(tickets.updatedAt);
    case "first_response_at":
      return time(tickets.firstResponseAt);
    case "resolved_at":
      return time(tickets.resolvedAt);
    case "first_response_breached":
      return { kind: "bool", expr: sql`${tickets.firstResponseBreached}` };
    case "resolution_breached":
      return { kind: "bool", expr: sql`${tickets.resolutionBreached}` };
    // Runbooks: kind and state are held to their values by database checks.
    case "runbook_kind":
      return canonical(sql`(select ${runbooks.kind} from ${runbooks} where ${runbooks.id} = ${tickets.runbookId})`);
    case "runbook_state":
      return canonical(sql`(select ${runbooks.state} from ${runbooks} where ${runbooks.id} = ${tickets.runbookId})`);
    case "is_runbook_task":
      return { kind: "bool", expr: sql`(${tickets.runbookId} is not null and ${tickets.taskKey} is not null)` };
    // No database check on this one, so it's read like free text.
    case "created_via":
      return text(tickets.createdVia);
    case "confidential":
      return { kind: "bool", expr: sql`${tickets.confidential}` };
    case "due_at":
      return time(tickets.dueAt);
    case "is_merged":
      return { kind: "bool", expr: sql`(${tickets.mergedIntoId} is not null)` };
    case "link_type":
      return { kind: "links" };
    default:
      return null;
  }
}

function sourceFor(field: string, catalog: FieldCatalog, now: Date): Source {
  if (!(field in catalog)) return { kind: "missing" };
  if (field.startsWith("custom.")) return { kind: "custom", key: field.slice("custom.".length) };
  return builtinSource(field, now) ?? { kind: "missing" };
}

// ---------------------------------------------------------------------------
// Reading JSON values the way JavaScript would
// ---------------------------------------------------------------------------

/**
 * Exactly the characters JavaScript's trim() removes: whitespace (tab,
 * vertical tab, form feed, space, no-break space, the other Unicode spaces,
 * byte order mark) and line ends.
 */
const JS_WHITESPACE =
  "\t\n\v\f\r                  　﻿";
/** Written into the SQL as a plain literal (it holds no quote), so there's no parameter per use. */
const WHITESPACE_LITERAL = sql.raw(`'${JS_WHITESPACE}'`);
/** trim(), as JavaScript does it. */
const trim = (expr: SQL) => sql`btrim(${expr}, ${WHITESPACE_LITERAL})`;
/** toText: trimmed, lower-cased, and NULL when that leaves nothing. */
const norm = (expr: SQL) => sql`nullif(lower(${trim(expr)}), '')`;

/** A custom value as raw jsonb (NULL when the key isn't there). */
const raw = (key: string) => sql`(${tickets.custom} -> ${key})`;

/**
 * String(value) for a plain JSON value (text, number, yes/no), as toText
 * reads it. NULL for null, lists and objects, which have no text.
 * Numbers go through float8 so 12.0 reads "12", like JavaScript.
 */
function plainString(v: SQL): SQL {
  return sql`(case jsonb_typeof(${v})
    when 'string' then ${v} #>> '{}'
    when 'number' then (${v} #>> '{}')::float8::text
    when 'boolean' then ${v} #>> '{}'
  end)`;
}

// ---------------------------------------------------------------------------
// The ticket's value, per type
// ---------------------------------------------------------------------------

/**
 * The distinct types of the ticket's active links, at either end of the link,
 * as loadTicketFacts reads them. Types are code constants, already lower-case.
 */
const linkTypes = sql`array(select distinct ${ticketLinks.type} from ${ticketLinks}
  where (${ticketLinks.sourceId} = ${tickets.id} or ${ticketLinks.targetId} = ${tickets.id}) and ${ticketLinks.removedAt} is null)`;

/** toText of the value, or NULL. */
function textOf(source: Source): SQL {
  switch (source.kind) {
    case "text":
      return norm(source.expr);
    case "canonical":
      return source.expr;
    case "custom":
      return norm(plainString(raw(source.key)));
    case "bool":
      return sql`(case when ${source.expr} then 'true' else 'false' end)`;
    case "tags":
    case "links":
    case "time":
    case "missing":
      // A list has no text (toText), and dates are compared with dayOf and timeMsOf.
      return sql`null::text`;
  }
}

/** toNumber: JSON numbers, and strings that are only a number. */
function numberOf(source: Source): SQL {
  if (source.kind !== "custom") return sql`null::float8`;
  const v = raw(source.key);
  const text = trim(sql`(${v} #>> '{}')`);
  return sql`(case
    when jsonb_typeof(${v}) = 'number' then (${v} #>> '{}')::float8
    when jsonb_typeof(${v}) = 'string' and ${text} ~ '^[-+]?([0-9]+\\.?[0-9]*|\\.[0-9]+)([eE][-+]?[0-9]+)?$'
      then case when abs(${text}::numeric) < 1.7e308 then ${text}::float8 end
  end)`;
}

/** Same pattern as ISO_DATE_TIME in conditions.ts. */
const ISO_PATTERN = "^([0-9]{4})-([0-9]{2})-([0-9]{2})(T([0-9]{2}):([0-9]{2})(:([0-9]{2})(\\.[0-9]{1,6})?)?(Z|[-+]([0-9]{2}):([0-9]{2})))?$";
const EARLIEST = -62135596800000;
const LATEST = 253402300799999;

/**
 * toTime of a custom value as milliseconds since 1970 (a number), or NULL.
 * Checked step by step, like toTime, so a malformed value is "no date"
 * instead of an error that would break the whole list.
 */
function customTimeMs(key: string): SQL {
  const v = raw(key);
  const text = trim(sql`(${v} #>> '{}')`);
  const parts = sql`regexp_match(${text}, ${ISO_PATTERN})`;
  const part = (n: number) => sql`(${parts})[${sql.raw(String(n))}]`;
  const year = sql`${part(1)}::int`;
  const month = sql`${part(2)}::int`;
  const day = sql`${part(3)}::int`;
  const daysInMonth = sql`(case when ${month} = 2 then case when (${year} % 4 = 0 and ${year} % 100 <> 0) or ${year} % 400 = 0 then 29 else 28 end
    when ${month} in (4, 6, 9, 11) then 30 else 31 end)`;
  const validDate = sql`${year} >= 1 and ${month} between 1 and 12 and ${day} between 1 and ${daysInMonth}`;
  const validTime = sql`(${part(4)} is null or (${part(5)}::int <= 23 and ${part(6)}::int <= 59 and coalesce(${part(8)}::int, 0) <= 59))`;
  const validOffset = sql`(${part(11)} is null or (${part(11)}::int <= 14 and ${part(12)}::int <= 59))`;
  const parsed = sql`(case when ${part(4)} is null
      then ((${part(1)} || '-' || ${part(2)} || '-' || ${part(3)})::date)::timestamp at time zone 'UTC'
      else ${text}::timestamptz end)`;
  const fromString = sql`(case when ${parts} is not null then
      case when ${validDate} then case when ${validTime} and ${validOffset} then
        extract(epoch from date_trunc('milliseconds', ${parsed})) * 1000
      end end
    end)`;
  return sql`(case
    when jsonb_typeof(${v}) = 'number' then
      case when (${v} #>> '{}')::numeric between ${sql.raw(String(EARLIEST))} and ${sql.raw(String(LATEST))} then (${v} #>> '{}')::float8 end
    when jsonb_typeof(${v}) = 'string' then ${fromString}::float8
  end)`;
}

/** toTime as milliseconds, or NULL. */
function timeMsOf(source: Source): SQL {
  if (source.kind === "time") return sql`(extract(epoch from ${source.expr}) * 1000)::float8`;
  if (source.kind === "custom") return customTimeMs(source.key);
  return sql`null::float8`;
}

/** toDay: the UTC calendar day of the value, or NULL. */
function dayOf(source: Source): SQL {
  if (source.kind === "time") return sql`(${source.expr} at time zone 'UTC')::date`;
  // new Date(ms) drops fractions of a millisecond toward zero.
  return sql`(to_timestamp(trunc(${timeMsOf(source)}) / 1000.0) at time zone 'UTC')::date`;
}

/** toBool(value) ?? false: only true and "true" count as yes. */
function boolOf(source: Source): SQL {
  if (source.kind === "bool") return source.expr;
  if (source.kind === "custom") return sql`coalesce(${raw(source.key)} in ('true'::jsonb, '"true"'::jsonb), false)`;
  return FALSE;
}

/** toList: the values as toText, without empties. */
function listOf(source: Source): SQL {
  switch (source.kind) {
    case "tags":
      return sql`array(select n from (select ${norm(sql`t`)} as n from unnest(${tickets.tags}) as t) as s where n is not null)`;
    case "links":
      return linkTypes;
    case "custom": {
      const v = raw(source.key);
      return sql`(case when jsonb_typeof(${v}) = 'array' then
          array(select n from (select ${norm(plainString(sql`e`))} as n from jsonb_array_elements(${v}) as e) as s where n is not null)
        else array(select n from (select ${textOf(source)} as n) as s where n is not null) end)`;
    }
    case "missing":
    case "time":
      return sql`'{}'::text[]`;
    default:
      return sql`array(select n from (select ${textOf(source)} as n) as s where n is not null)`;
  }
}

/** isEmpty: nothing, blank text, or an empty list. False and 0 are not empty. */
function emptyOf(source: Source): SQL {
  switch (source.kind) {
    case "missing":
      return TRUE;
    case "text":
      return sql`(${source.expr} is null or ${trim(source.expr)} = '')`;
    case "canonical":
      return sql`(${source.expr} is null)`;
    case "time":
      return sql`(${source.expr} is null)`;
    case "bool":
      return FALSE;
    case "tags":
      return sql`(cardinality(${tickets.tags}) = 0)`;
    case "links":
      return sql`(cardinality(${linkTypes}) = 0)`;
    case "custom": {
      const v = raw(source.key);
      return sql`(${v} is null or jsonb_typeof(${v}) = 'null'
        or (jsonb_typeof(${v}) = 'string' and ${trim(sql`(${v} #>> '{}')`)} = '')
        or (jsonb_typeof(${v}) = 'array' and jsonb_array_length(${v}) = 0))`;
    }
  }
}

// ---------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------

function textArray(values: string[]): SQL {
  if (values.length === 0) return sql`'{}'::text[]`;
  return sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;
}

/** equals() in conditions.ts: never NULL. */
function equalsSql(info: FieldInfo, source: Source, wanted: unknown): SQL {
  switch (info.type) {
    case "number": {
      const b = toNumber(wanted);
      return b === null ? FALSE : yes(sql`${numberOf(source)} = ${b}::float8`);
    }
    case "date": {
      const b = toDay(wanted);
      return b === null ? FALSE : yes(sql`${dayOf(source)} = ${b}::date`);
    }
    case "boolean": {
      const b = toBool(wanted);
      return b === null ? FALSE : yes(sql`${boolOf(source)} = ${b}`);
    }
    case "list": {
      // Same set of values, in any order.
      const b = textArray([...new Set(toList(wanted))]);
      return yes(sql`(${listOf(source)} <@ ${b} and ${listOf(source)} @> ${b})`);
    }
    default: {
      const b = toText(wanted);
      return b === null ? FALSE : yes(sql`${textOf(source)} = ${b}`);
    }
  }
}

/** rank() in conditions.ts, on the ticket's side. */
function rankSql(info: FieldInfo, source: Source): SQL | null {
  if (info.type === "number") return numberOf(source);
  if (info.type === "date") return timeMsOf(source);
  if (info.type === "enum" && info.ordered && info.options) {
    // 1-based; rankOfWanted counts the same way. Only the order matters.
    return sql`array_position(${textArray(info.options.map((o) => o.value.toLowerCase()))}, ${textOf(source)})::float8`;
  }
  return null;
}

/** rank() in conditions.ts, on the condition's side. */
function rankOfWanted(info: FieldInfo, value: unknown): number | null {
  if (info.type === "number") return toNumber(value);
  if (info.type === "date") return toTime(value);
  if (info.type === "enum" && info.ordered && info.options) {
    const text = toText(value);
    const index = info.options.findIndex((o) => o.value.toLowerCase() === text);
    return index === -1 ? null : index + 1;
  }
  return null;
}

function wantedList(value: Condition["value"]): unknown[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}

function conditionSql(condition: Condition, catalog: FieldCatalog, now: Date): SQL {
  // Same fallback as infoFor() in conditions.ts.
  const info: FieldInfo = catalog[condition.field] ?? {
    field: condition.field,
    label: condition.field,
    type: "text",
    custom: condition.field.startsWith("custom."),
  };
  if (info.type === "team" && condition.field in catalog) return teamConditionSql(info, condition);
  const source = sourceFor(condition.field, catalog, now);
  const { op, value } = condition;

  switch (op) {
    case "is_empty":
      return emptyOf(source);
    case "is_not_empty":
      return sql`not ${emptyOf(source)}`;
    case "eq":
      return equalsSql(info, source, value);
    case "neq":
      return sql`not ${equalsSql(info, source, value)}`;
    case "contains":
    case "not_contains": {
      const wanted = toText(value);
      if (wanted === null) return op === "contains" ? FALSE : TRUE;
      const hit =
        info.type === "list" ? yes(sql`${wanted} = any(${listOf(source)})`) : yes(sql`strpos(${textOf(source)}, ${wanted}) > 0`);
      return op === "contains" ? hit : sql`not ${hit}`;
    }
    case "in":
    case "not_in": {
      const options = wantedList(value);
      let hit: SQL;
      if (info.type === "list") {
        // Any overlap.
        const texts = options.map(toText).filter((v): v is string => v !== null);
        hit = yes(sql`${listOf(source)} && ${textArray(texts)}`);
      } else {
        hit = options.length ? sql`(${sql.join(options.map((o) => equalsSql(info, source, o)), sql` or `)})` : FALSE;
      }
      return op === "in" ? hit : sql`not ${hit}`;
    }
    case "gt":
    case "lt": {
      const left = rankSql(info, source);
      const right = rankOfWanted(info, value);
      if (left === null || right === null) return FALSE;
      return yes(op === "gt" ? sql`${left} > ${right}::float8` : sql`${left} < ${right}::float8`);
    }
    case "changed_to":
      // A list of tickets has no "what just changed": like the JS side without changes.
      return FALSE;
  }
}

/**
 * The department field, with roll-up: "department is IT" becomes "team_id is
 * one of IT and every department below it", worked out from the catalog's
 * tree (the same tree the JS evaluator walks up), so both agree.
 */
function teamConditionSql(info: FieldInfo, condition: Condition): SQL {
  const { op, value } = condition;
  const column = sql`lower(${tickets.teamId}::text)`;
  const wanted = new Set(
    (Array.isArray(value) ? value : value === undefined ? [] : [value])
      .filter((v): v is string => typeof v === "string" && v.trim() !== "")
      .map((v) => v.trim().toLowerCase()),
  );
  // Every department whose chain up the tree reaches a wanted one (and the wanted ones themselves).
  const ids = new Set(wanted);
  for (const id of Object.keys(info.parents ?? {})) {
    if (teamChain(info, id).some((a) => wanted.has(a))) ids.add(id);
  }
  const within = ids.size ? yes(sql`${column} in (${sql.join([...ids].map((id) => sql`${id}`), sql`, `)})`) : FALSE;
  switch (op) {
    case "is_empty":
      return sql`(${tickets.teamId} is null)`;
    case "is_not_empty":
      return sql`(${tickets.teamId} is not null)`;
    case "eq":
    case "in":
      return within;
    case "neq":
    case "not_in":
      return sql`not ${within}`;
    default:
      return FALSE; // changed_to: a list has no "what just changed"; gt/lt don't apply
  }
}

function isGroup(node: ConditionNode): node is ConditionGroup {
  return "all" in node || "any" in node;
}

function nodeSql(node: ConditionNode, catalog: FieldCatalog, now: Date): SQL {
  if (!isGroup(node)) return sql`(${conditionSql(node, catalog, now)})`;
  const parts = ("all" in node ? node.all : node.any).map((child) => nodeSql(child, catalog, now));
  // An empty group puts no limits on the ticket, so it matches.
  if (parts.length === 0) return TRUE;
  return sql`(${sql.join(parts, "all" in node ? sql` and ` : sql` or `)})`;
}

/**
 * The where-clause for these conditions, on the `tickets` table. Tokens are
 * resolved for `context` ("$me" = the person looking, "$myTeams" = their
 * departments; "now" for "$daysAgo"
 * and the SLA status, bound as a parameter so a list and its counts agree).
 * Fields missing from `catalog` count as empty, so leaving archived fields
 * out of it makes their conditions empty.
 */
export function compileConditions(conditions: Conditions, catalog: FieldCatalog, context: EvaluationContext = {}): SQL {
  const now = context.now ?? new Date();
  return nodeSql(resolveTokens(conditions, { me: context.me ?? null, myTeams: context.myTeams ?? [], now }), catalog, now);
}
