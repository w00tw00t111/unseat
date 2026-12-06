"use client";

// The report builder: pick a metric, how to split it, which tickets count,
// the date range and the chart. Every change updates the URL, and the
// server re-renders the preview from it (the preview stays on screen,
// dimmed, while the new numbers load). The rules that keep the choices
// compatible live in lib/reports/builder-rules.ts.

import { usePathname, useRouter } from "next/navigation";
import { createContext, use, useState, useTransition } from "react";
import { Input, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { builderQuery } from "@/lib/reports/builder-params";
import { reconcile } from "@/lib/reports/builder-rules";
import { BUILDER_METRICS, type BuilderMetricId } from "@/lib/reports/catalog";
import { RANGE_PRESETS, type ChartType, type ReportDefinitionInput } from "@/lib/reports/definition";
import type { FieldFilters, ReportField } from "@/lib/reports/sql";
import { FilterEditor, filterDefs } from "./filter-editor";
import { Segmented } from "./segmented";

const METRIC_GROUPS: { label: string; ids: BuilderMetricId[] }[] = [
  { label: "Volume", ids: ["tickets_created", "tickets_resolved", "tickets_open"] },
  { label: "Speed", ids: ["first_response_median", "first_response_p90", "resolution_median", "resolution_p90"] },
  { label: "AI", ids: ["ai_resolved", "ai_resolved_rate", "ai_cost"] },
  { label: "Quality and SLAs", ids: ["reopen_rate", "sla_first_response_compliance", "sla_resolution_compliance", "sla_breaches"] },
  {
    label: "HR Runbooks",
    ids: ["runbooks_started", "runbooks_completed", "runbook_ready_median", "runbook_day1_ready_rate", "runbook_access_removed_median", "runbooks_open", "runbook_tasks_overdue"],
  },
];

const CHARTS: { value: ChartType; label: string }[] = [
  { value: "number", label: "Number" },
  { value: "bar", label: "Bars" },
  { value: "line", label: "Line" },
  { value: "column", label: "Columns" },
  { value: "table", label: "Table" },
];

/** The definition being edited, for the Save buttons rendered inside the form. */
const BuilderContext = createContext<{ definition: ReportDefinitionInput; pending: boolean } | null>(null);
export function useBuilder() {
  const value = use(BuilderContext);
  if (!value) throw new Error("useBuilder() must be used inside <BuilderForm>");
  return value;
}

export type BuilderOptions = {
  fields: ReportField[];
  assignees: { id: string; name: string }[];
  categories: string[];
  /** Departments the person can see, labelled "IT › Network". */
  teams: { id: string; label: string }[];
  groupOptions: { value: string; label: string }[];
  /** "Created via" choices, labelled as the inbox labels them. */
  origins: { value: string; label: string }[];
};

export function BuilderForm({
  initial,
  options,
  issues,
  actions,
  children,
}: {
  initial: ReportDefinitionInput;
  options: BuilderOptions;
  /** What the service said was wrong with the current definition, by setting. */
  issues: Record<string, string>;
  /** Save buttons and the like, shown under the settings. */
  actions?: React.ReactNode;
  /** The preview, rendered on the server. */
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [def, setDef] = useState(initial);
  // The server re-renders this page for every address we push, and with
  // quick changes those renders can arrive late. A late one for an address
  // we pushed ourselves is ignored (it would undo newer changes); any other
  // address (Back, Forward, a link) is followed.
  const incoming = builderQuery(initial);
  const [lastIncoming, setLastIncoming] = useState(incoming);
  const [pushed, setPushed] = useState<string[]>([]);
  if (incoming !== lastIncoming) {
    setLastIncoming(incoming);
    if (!pushed.includes(incoming)) {
      setDef(initial);
      setPushed([]);
    }
  }

  const apply = (next: ReportDefinitionInput) => {
    setDef(next);
    const query = builderQuery(next);
    setPushed((p) => [...p.slice(-30), query]);
    startTransition(() => router.replace(`${pathname}?${query}`, { scroll: false }));
  };
  const update = (patch: Partial<ReportDefinitionInput>, changed?: "metric" | "chart" | "groupBy" | "over") =>
    apply(changed ? reconcile({ ...def, ...patch }, changed) : { ...def, ...patch });

  const metric = BUILDER_METRICS[def.metric];
  const range = def.range ?? { preset: "30d" };
  const custom = !("preset" in range);
  const grouped = (def.groupBy ?? "none") !== "none";

  return (
    <div className="grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)] lg:items-start">
      {/* Not a <form>: every control applies as it changes, and the Save
          dialogs have forms of their own (a submit inside would bubble here). */}
      <section
        aria-label="Report settings"
        className="grid gap-4 rounded-xl border bg-card p-4 lg:sticky lg:top-4"
      >
        <div className="grid gap-1.5">
          <label htmlFor="report-metric" className="text-[0.82rem] leading-snug">
            Metric
          </label>
          <Select id="report-metric" value={def.metric} onChange={(e) => update({ metric: e.target.value as BuilderMetricId }, "metric")}>
            {METRIC_GROUPS.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.ids.map((id) => (
                  <option key={id} value={id}>
                    {BUILDER_METRICS[id].label}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
          <p className="text-[0.75rem] leading-snug text-muted-foreground">{metric.help}</p>
        </div>

        <Segmented legend="Chart" name="chart" value={def.chart ?? "table"} options={CHARTS} onChange={(chart) => update({ chart }, "chart")} />

        <div className="grid gap-1.5">
          <label htmlFor="report-group" className="text-[0.82rem] leading-snug">
            Split by field
          </label>
          <Select id="report-group" value={def.groupBy ?? "none"} onChange={(e) => update({ groupBy: e.target.value }, "groupBy")} aria-invalid={!!issues.groupBy}>
            <option value="none">Don&apos;t split</option>
            {options.groupOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          {issues.groupBy && <p className="text-[0.75rem] text-destructive">{issues.groupBy}</p>}
        </div>

        {grouped && (
          <div className="grid gap-1.5">
            <label htmlFor="report-limit" className="text-[0.82rem] leading-snug">
              Show
            </label>
            <Select id="report-limit" value={String(def.limit ?? 10)} onChange={(e) => update({ limit: Number(e.target.value) })}>
              {[5, 10, 20, 50].map((n) => (
                <option key={n} value={n}>
                  The top {n}, then &quot;Other&quot;
                </option>
              ))}
            </Select>
            {def.chart === "line" && <p className="text-[0.75rem] text-muted-foreground">Line charts show the top 4 groups so every line stays readable.</p>}
          </div>
        )}

        <Segmented
          legend="Over time"
          name="over"
          value={def.over ?? "none"}
          disabled={metric.snapshot}
          options={[
            { value: "none", label: "No" },
            { value: "day", label: "Day" },
            { value: "week", label: "Week" },
            { value: "month", label: "Month" },
          ]}
          onChange={(over) => update({ over }, "over")}
        />
        {metric.snapshot && <p className="-mt-2 text-[0.75rem] text-muted-foreground">{metric.label} is a snapshot of right now, so it has no history to draw.</p>}
        {issues.over && <p className="-mt-2 text-[0.75rem] text-destructive">{issues.over}</p>}

        <div className="grid gap-1.5">
          <label htmlFor="report-range" className="text-[0.82rem] leading-snug">
            Date range
          </label>
          <Select
            id="report-range"
            value={custom ? "custom" : range.preset}
            disabled={metric.snapshot}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "custom") {
                const today = new Date().toISOString().slice(0, 10);
                update({ range: { from: today, to: today } });
              } else update({ range: { preset: v as (typeof RANGE_PRESETS)[number]["value"] } });
            }}
          >
            {RANGE_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
            <option value="custom">Custom dates</option>
          </Select>
          {custom && <CustomDates from={range.from} to={range.to} onApply={(from, to) => update({ range: { from, to } })} />}
          {issues.range && <p className="text-[0.75rem] text-destructive">{issues.range}</p>}
        </div>

        <fieldset className="grid gap-2">
          <legend className="mb-1.5 text-[0.82rem] leading-snug">Only count tickets where</legend>
          <FilterEditor
            value={(def.filters ?? {}) as FieldFilters}
            onChange={(filters) => update({ filters: filters as ReportDefinitionInput["filters"] })}
            defs={filterDefs(options.fields, options.assignees, options.categories, options.teams, options.origins)}
          />
          {issues.filters && <p className="text-[0.75rem] text-destructive">{issues.filters}</p>}
        </fieldset>

        {actions && (
          <BuilderContext value={{ definition: def, pending }}>
            <div className="grid gap-2 border-t pt-4">{actions}</div>
          </BuilderContext>
        )}
      </section>

      <div aria-busy={pending} data-pending={pending} className="min-w-0 transition-opacity duration-150 data-[pending=true]:opacity-55">
        {children}
      </div>
    </div>
  );
}

function CustomDates({ from, to, onApply }: { from: string; to: string; onApply: (from: string, to: string) => void }) {
  const [draft, setDraft] = useState({ from, to });
  return (
    <div className="grid grid-cols-2 gap-2">
      <label className="sr-only" htmlFor="report-from">
        From
      </label>
      <Input id="report-from" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
      <label className="sr-only" htmlFor="report-to">
        To
      </label>
      <Input id="report-to" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
      <Button type="button" variant="outline" className="col-span-2 h-11 sm:h-8" disabled={!draft.from || !draft.to} onClick={() => onApply(draft.from, draft.to)}>
        Apply dates
      </Button>
    </div>
  );
}
