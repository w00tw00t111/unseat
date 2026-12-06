// The pieces every report query shares: the filter input, field and time
// zone lookups, scoping to what the viewer may see, and running a query with
// the JIT compiler off. Used by lib/services/reports.ts (ticket metrics) and
// lib/services/reports-runbooks.ts (runbook metrics).

import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import { FieldFiltersInput } from "@/lib/reports/definition";
import { fieldFilters, ticketScope, type FieldFilters, type MergedMode, type ReportField } from "@/lib/reports/sql";
import { isTimeZone } from "@/lib/reports/time";
import { getSetting } from "@/lib/settings";
import { parseInput } from "./shared";

const MAX_RANGE_DAYS = 731;

/** Shared by every report: a date range plus any field. */
export const ReportFiltersInput = FieldFiltersInput.extend({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
})
  .refine((f) => Date.parse(f.from) < Date.parse(f.to), { message: "The start date must be before the end date", path: ["from"] })
  .refine((f) => Date.parse(f.to) - Date.parse(f.from) <= MAX_RANGE_DAYS * 86_400_000, {
    message: "Pick a range of two years or less",
    path: ["to"],
  });
export type ReportFilters = z.infer<typeof ReportFiltersInput>;

export type Ratio = { numerator: number; denominator: number; rate: number | null };

/** One value of a metric and how many tickets (or runs, or runbooks) it is based on. */
export type Cell = { value: number | null; n: number };

/** One row of a single-metric query: its group, its bucket on a chart over time, and its value. */
export type SimpleRow = { group: string | null; bucket: string | null; value: number | null; n: number; unpriced?: string[] };

/** Which groups to keep; the rest fold into "Other". */
export type Keep = { values: string[]; includeNull: boolean };

export const ratio = (numerator: number, denominator: number): Ratio => ({
  numerator,
  denominator,
  rate: denominator > 0 ? numerator / denominator : null,
});

export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
export const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function loadFields(): Promise<ReportField[]> {
  const rows = (await getDb().execute(sql`
    select key, label, type, options, archived_at is not null as archived, depends_on as "dependsOn"
    from field_definitions where entity = 'ticket'
    order by archived_at nulls first, position, created_at`)) as unknown as ReportField[];
  return rows.map((r) => ({ ...r, options: r.options ?? [] }));
}

/** The organisation's time zone (Settings), which decides where report days start. */
export async function orgTimeZone(): Promise<string> {
  const zone = (await getSetting("org")).timezone;
  return zone && isTimeZone(zone) ? zone : "UTC";
}

/**
 * The field filters, limited to the tickets this person may see (admins:
 * all). Merged tickets are left out unless the filters ask for them; pass
 * "events" for counts of things that happened on a ticket before it merged.
 */
export function scopedFilters(actor: Actor, filters: FieldFilters, fields: ReportField[], merged: MergedMode = "tickets"): SQL {
  return sql`${fieldFilters(filters, fields, merged)} and ${ticketScope(actor)}`;
}

/** The permission check, the parsed filters, the fields and the scoped WHERE, for one report. */
export async function prepare(actor: Actor, input: unknown) {
  assertCan(actor, "reports.read");
  const filters = parseInput(ReportFiltersInput, input);
  const fields = await loadFields();
  return { filters, fields, where: scopedFilters(actor, filters, fields), db: getDb() };
}

/**
 * Runs one report query with Postgres's JIT compiler off. The report queries
 * look expensive to the planner (percentiles, per-group subqueries), so
 * Postgres decides to compile them to machine code first, which on a 20k
 * ticket helpdesk took about a second, longer than the query itself.
 * "set local" only lasts for this transaction, so nothing else is affected.
 */
export async function runReportQuery(db: Db, query: SQL): Promise<Record<string, unknown>[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local jit = off`);
    return (await tx.execute(query)) as unknown as Record<string, unknown>[];
  });
}

export type Bucketing = { ts: SQL; unit: "day" | "week" | "month"; timeZone: string };

/** A timestamp as the start of its day, week (Monday) or month, in the org time zone. */
export const bucketOf = (ts: SQL, b: Omit<Bucketing, "ts">) => sql`to_char(date_trunc(${b.unit}, (${ts}) at time zone ${b.timeZone}), 'YYYY-MM-DD')`;
