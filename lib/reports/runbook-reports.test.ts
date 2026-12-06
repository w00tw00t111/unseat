// The runbook parts of the report definitions, URL filters, grouping and the
// builder rules (HR Runbooks, v1.2). The SQL itself is tested against a real
// Postgres in lib/services/reports-runbooks.db.test.ts.

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { builderQuery, parseBuilderParams } from "./builder-params";
import { defaultGroupFor, reconcile } from "./builder-rules";
import { BUILDER_METRICS, RUNBOOK_METRIC_IDS, countOf, isRunbookMetric } from "./catalog";
import { ReportDefinition } from "./definition";
import { BUILT_IN_GROUP_OPTIONS } from "./group-options";
import { METRICS } from "./metrics";
import { hasFieldFilters, parseReportParams, reportQuery } from "./params";
import { fieldFilters, groupSpec, labelFor } from "./sql";
import { summarizeDefinition } from "./summary";

const NOW = Date.parse("2026-12-05T15:30:00Z");
const render = (fragment: SQL) => new PgDialect().sqlToQuery(fragment);

describe("runbook metrics in the catalog", () => {
  it("lists every runbook metric, each with a documented definition and the right noun", () => {
    for (const id of RUNBOOK_METRIC_IDS) {
      expect(isRunbookMetric(id)).toBe(true);
      expect(METRICS[BUILDER_METRICS[id].definition], id).toBeDefined();
      expect(BUILDER_METRICS[id].noun, id).toBe(id === "runbook_tasks_overdue" ? "task" : "runbook");
    }
    expect(isRunbookMetric("tickets_created")).toBe(false);
    expect(countOf(1, "runbook")).toBe("1 runbook");
    expect(countOf(1200, "task")).toBe("1,200 tasks");
    expect(countOf(2)).toBe("2 tickets");
  });

  it("treats open runbooks and overdue tasks as snapshots, so they can't be drawn over time", () => {
    expect(ReportDefinition.safeParse({ metric: "runbooks_started", chart: "column", over: "week" }).success).toBe(true);
    expect(ReportDefinition.safeParse({ metric: "runbook_day1_ready_rate", chart: "line", over: "month", groupBy: "team" }).success).toBe(true);
    for (const metric of ["runbooks_open", "runbook_tasks_overdue"]) {
      const r = ReportDefinition.safeParse({ metric, chart: "line", over: "day" });
      expect(r.success, metric).toBe(false);
      expect(r.success ? null : r.error.issues[0].path[0]).toBe("over");
      expect(ReportDefinition.safeParse({ metric, chart: "bar", groupBy: "runbook_state" }).success, metric).toBe(true);
    }
  });
});

describe("runbook filters", () => {
  it("validates the runbook fields like any other filter (Rule 7)", () => {
    const ok = ReportDefinition.safeParse({
      metric: "tickets_created",
      filters: { runbookKind: ["onboarding"], runbookState: ["active", "requested"], createdVia: ["intake_form"], confidential: false, isRunbookTask: "any", due: "overdue" },
    });
    expect(ok.success).toBe(true);
    const bad = (filters: object) => ReportDefinition.safeParse({ metric: "tickets_created", filters }).success;
    expect(bad({ runbookKind: ["sideboarding"] })).toBe(false);
    expect(bad({ runbookState: ["paused"] })).toBe(false);
    expect(bad({ createdVia: ["fax"] })).toBe(false);
    expect(bad({ isRunbookTask: "maybe" })).toBe(false);
    expect(bad({ due: "soon" })).toBe(false);
  });

  it("reads and writes them in the URL, the same names on the page and in the builder", () => {
    const p = parseReportParams(
      { runbookKind: "offboarding", runbookState: ["active", "requested"], createdVia: "runbook", confidential: "yes", task: "any", due: "set" },
      NOW,
    );
    expect(p.filters).toMatchObject({
      runbookKind: ["offboarding"],
      runbookState: ["active", "requested"],
      createdVia: ["runbook"],
      confidential: true,
      isRunbookTask: "any",
      due: "set",
    });
    expect(hasFieldFilters(p.filters)).toBe(true);
    // Round trip through the page's links.
    const again = parseReportParams(Object.fromEntries(new URLSearchParams(reportQuery(p)).entries()), NOW);
    expect(again.filters).toMatchObject({ confidential: true, isRunbookTask: "any", due: "set", createdVia: ["runbook"] });

    expect(parseReportParams({ task: "yes", confidential: "no" }, NOW).filters).toMatchObject({ isRunbookTask: true, confidential: false });
    // Nonsense is dropped, not passed on.
    expect(parseReportParams({ task: "sometimes", confidential: "maybe", due: "later" }, NOW).filters).toEqual({
      from: "2026-11-06T00:00:00.000Z",
      to: "2026-12-06T00:00:00.000Z",
    });
    expect(hasFieldFilters(parseReportParams({ task: "no" }, NOW).filters)).toBe(true);

    const def = { metric: "runbooks_open" as const, chart: "bar" as const, groupBy: "runbook_state", filters: { runbookKind: ["onboarding" as const], isRunbookTask: true } };
    expect(parseBuilderParams(Object.fromEntries(new URLSearchParams(builderQuery(def)).entries()))).toMatchObject(def);
  });

  it("leaves task tickets out unless the filter asks for them", () => {
    const sqlOf = (f: object) => render(fieldFilters(f, [])).sql;
    const isTask = "(t.runbook_id is not null and t.task_key is not null)";
    expect(sqlOf({})).toContain(`not ${isTask}`);
    expect(sqlOf({ isRunbookTask: false })).toContain(`not ${isTask}`);
    expect(sqlOf({ isRunbookTask: true })).toContain(isTask);
    expect(sqlOf({ isRunbookTask: true })).not.toContain(`not ${isTask}`);
    expect(sqlOf({ isRunbookTask: "any" })).not.toContain(isTask);
  });

  it("passes every value as a parameter", () => {
    const q = render(fieldFilters({ runbookKind: ["onboarding"], runbookState: ["active"], createdVia: ["intake_form"], confidential: true, due: "none" }, []));
    expect(q.params).toEqual(expect.arrayContaining(["onboarding", "active", "intake_form", true]));
    expect(q.sql).not.toContain("onboarding");
    expect(q.sql).toContain("t.due_at is null");
  });
});

describe("grouping by the runbook fields", () => {
  const users = new Map<string, string>();

  it("offers every runbook field as a split, everywhere", () => {
    const values = BUILT_IN_GROUP_OPTIONS.map((o) => o.value);
    expect(values).toEqual(expect.arrayContaining(["runbook_kind", "runbook_state", "is_runbook_task", "created_via", "confidential", "due"]));
    expect(summarizeDefinition({ metric: "runbooks_open", chart: "bar", groupBy: "runbook_state" })).toBe("Open runbooks (now) · bars by runbook state");
  });

  it("labels their values", () => {
    expect(labelFor("onboarding", groupSpec("runbook_kind", []).labelling, users)).toBe("Onboarding");
    expect(labelFor("requested", groupSpec("runbook_state", []).labelling, users)).toBe("Requested");
    expect(labelFor("intake_form", groupSpec("created_via", []).labelling, users)).toBe("The HR intake form");
    expect(labelFor("true", groupSpec("confidential", []).labelling, users)).toBe("Yes");
    expect(labelFor("false", groupSpec("is_runbook_task", []).labelling, users)).toBe("No");
    expect(labelFor("2026-12", groupSpec("due", []).labelling, users)).toBe("Dec 2026");
    expect(labelFor(null, groupSpec("runbook_kind", []).labelling, users)).toBe("(none)");
  });

  it("puts due times in the organisation's month", () => {
    expect(render(groupSpec("due", [], "Pacific/Auckland").source).params).toContain("Pacific/Auckland");
  });
});

describe("builder defaults for runbook metrics", () => {
  it("splits a bar chart by the field that answers the metric", () => {
    expect(defaultGroupFor("runbooks_open")).toBe("runbook_state");
    expect(defaultGroupFor("runbook_tasks_overdue")).toBe("team");
    expect(defaultGroupFor("runbook_day1_ready_rate")).toBe("runbook_kind");
    expect(defaultGroupFor("tickets_created")).toBe("category");
    expect(reconcile({ metric: "runbook_tasks_overdue", chart: "bar" }, "chart")).toMatchObject({ groupBy: "team", over: "none" });
    expect(reconcile({ metric: "runbooks_open", chart: "line" }, "chart")).toMatchObject({ chart: "number", over: "none" });
  });
});
