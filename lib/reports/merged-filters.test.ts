// v1.3: merged tickets are left out of ticket metrics unless the filters ask
// for them. The SQL itself is checked against real tickets in
// lib/services/reports-merged.db.test.ts.

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { BUILDER_METRICS } from "./catalog";
import { ReportDefinition } from "./definition";
import { BUILT_IN_GROUPS } from "./group-options";
import { METRICS } from "./metrics";
import { hasFieldFilters, parseFieldFilters, parseReportParams, reportQuery } from "./params";
import { fieldFilters, groupSpec, labelFor, mergedEventFilter, mergedTicketFilter } from "./sql";
import { summarizeDefinition } from "./summary";

const text = (fragment: SQL) => new PgDialect().sqlToQuery(fragment).sql;

describe("which tickets count, as far as merging goes", () => {
  it("leaves merged tickets out by default", () => {
    expect(text(mergedTicketFilter({}))).toBe("not (t.merged_into_id is not null)");
    expect(text(fieldFilters({}, []))).toContain("not (t.merged_into_id is not null)");
  });

  it("includes them with Include merged tickets, and Is merged overrides it", () => {
    expect(text(mergedTicketFilter({ includeMerged: true }))).toBe("true");
    expect(text(mergedTicketFilter({ isMerged: true }))).toBe("(t.merged_into_id is not null)");
    expect(text(mergedTicketFilter({ isMerged: true, includeMerged: false }))).toBe("(t.merged_into_id is not null)");
    expect(text(mergedTicketFilter({ isMerged: false, includeMerged: true }))).toBe("not (t.merged_into_id is not null)");
  });

  it("keeps merged tickets for event counts unless Is merged is set", () => {
    expect(text(mergedEventFilter({}))).toBe("true");
    expect(text(fieldFilters({}, [], "events"))).not.toContain("merged_into_id");
    expect(text(mergedEventFilter({ isMerged: false }))).toBe("not (t.merged_into_id is not null)");
    expect(text(fieldFilters({}, [], "none"))).not.toContain("merged_into_id");
  });
});

describe("Is merged as a split field (Rule 7)", () => {
  it("is a built-in group labelled Yes and No", () => {
    expect(BUILT_IN_GROUPS).toContain("is_merged");
    const spec = groupSpec("is_merged", []);
    expect(spec.label).toBe("Is merged");
    expect(labelFor("true", spec.labelling, new Map())).toBe("Yes");
    expect(text(spec.source)).toContain("t.merged_into_id is not null");
  });
});

describe("the merged filter in the URL", () => {
  it("reads ?merged=any|yes|no and writes it back", () => {
    expect(parseFieldFilters({ merged: "any" })).toEqual({ includeMerged: true });
    expect(parseFieldFilters({ merged: "yes" })).toEqual({ isMerged: true });
    expect(parseFieldFilters({ merged: "no" })).toEqual({ isMerged: false });
    expect(parseFieldFilters({ merged: "junk" })).toEqual({});
    for (const merged of ["any", "yes", "no"]) {
      const p = parseReportParams({ merged }, Date.parse("2026-12-05T12:00:00Z"));
      expect(new URLSearchParams(reportQuery(p)).get("merged")).toBe(merged);
      expect(hasFieldFilters(p.filters)).toBe(true);
    }
    expect(new URLSearchParams(reportQuery(parseReportParams({}, Date.parse("2026-12-05T12:00:00Z")))).has("merged")).toBe(false);
  });
});

describe("saved reports and the new metrics", () => {
  it("store includeMerged and isMerged in the definition", () => {
    const def = ReportDefinition.parse({ metric: "tickets_created", filters: { includeMerged: true } });
    expect(def.filters.includeMerged).toBe(true);
    expect(ReportDefinition.safeParse({ metric: "tickets_created", filters: { isMerged: "yes" } }).success).toBe(false);
    expect(summarizeDefinition({ metric: "tickets_created", filters: { includeMerged: true } })).toContain("1 filter");
  });

  it("offer Tickets merged and Tickets split, with help text", () => {
    expect(BUILDER_METRICS.tickets_merged.help).toBe("Duplicates combined into another ticket in the date range; not counted in Tickets created.");
    expect(BUILDER_METRICS.tickets_split.definition).toBe("tickets_split");
    expect(METRICS.tickets_created.definition).toContain("leaving out tickets merged");
    expect(METRICS.sla_breaches.definition).toContain("before it was merged");
    expect(ReportDefinition.safeParse({ metric: "tickets_merged", over: "week", chart: "column" }).success).toBe(true);
  });
});
