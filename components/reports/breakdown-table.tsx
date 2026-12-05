"use client";

// The "By <field>" table on /reports. Click a column heading to sort by it
// (again to reverse). Empty cells ("–") always sort last. The Open count
// links to those tickets in the inbox when the inbox can filter by the field.

import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { formatDuration, formatPercent } from "@/lib/reports/format";
import { cn } from "@/lib/utils";

export type BreakdownTableRow = {
  key: string;
  label: string;
  /** "(none)" rows are shown quieter. */
  muted: boolean;
  created: number;
  open: number;
  resolved: number;
  aiShare: number | null;
  firstResponse: number | null;
  resolution: number | null;
  sla: number | null;
  slaTitle?: string;
  breaches: number;
  /** The inbox, filtered to this row's open tickets. */
  openHref: string | null;
};

type Column = keyof Pick<BreakdownTableRow, "label" | "created" | "open" | "resolved" | "aiShare" | "firstResponse" | "resolution" | "sla" | "breaches">;

const COLUMNS: { key: Column; label: string }[] = [
  { key: "created", label: "Created" },
  { key: "open", label: "Open" },
  { key: "resolved", label: "Resolved" },
  { key: "aiShare", label: "By AI" },
  { key: "firstResponse", label: "First response" },
  { key: "resolution", label: "Resolution" },
  { key: "sla", label: "SLA on time" },
  { key: "breaches", label: "Breaches" },
];

export function BreakdownTable({ groupLabel, rows }: { groupLabel: string; rows: BreakdownTableRow[] }) {
  // Starts in the server's order (most tickets first).
  const [sort, setSort] = useState<{ column: Column; dir: "asc" | "desc" } | null>(null);

  const sorted = sort
    ? [...rows].sort((a, b) => {
        const x = a[sort.column];
        const y = b[sort.column];
        if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
        const order = typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number);
        return sort.dir === "asc" ? order : -order;
      })
    : rows;

  const toggle = (column: Column) =>
    setSort((s) => (s?.column === column ? { column, dir: s.dir === "asc" ? "desc" : "asc" } : { column, dir: column === "label" ? "asc" : "desc" }));

  const heading = (column: Column, label: string, right: boolean) => {
    const active = sort?.column === column;
    const Icon = !active ? ChevronsUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th key={column} scope="col" aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={cn("py-1 font-medium", right ? "pl-3 text-right" : "pr-3")}>
        <button
          type="button"
          onClick={() => toggle(column)}
          className={cn(
            "-mx-1 inline-flex h-8 items-center gap-1 rounded-md px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
            active && "text-foreground",
            right && "flex-row-reverse",
          )}
        >
          {label}
          <Icon aria-hidden className={cn("size-3", !active && "opacity-50")} />
        </button>
      </th>
    );
  };

  return (
    <table data-testid="breakdown-table" className="w-full min-w-[46rem] text-[0.8rem]">
      <thead className="text-left text-muted-foreground">
        <tr className="border-b">
          {heading("label", groupLabel, false)}
          {COLUMNS.map((c) => heading(c.key, c.label, true))}
        </tr>
      </thead>
      <tbody className="divide-y">
        {sorted.map((r) => (
          <tr key={r.key}>
            <th scope="row" className={cn("py-1.5 pr-3 text-left font-normal", r.muted && "text-muted-foreground")}>{r.label}</th>
            <td className="py-1.5 pl-3 text-right tabular-nums">{r.created}</td>
            <td className="py-1.5 pl-3 text-right tabular-nums">
              {r.openHref && r.open > 0 ? (
                <Link href={r.openHref} className="text-link underline-offset-2 hover:underline" aria-label={`${r.open} open: ${r.label} in the inbox`}>
                  {r.open}
                </Link>
              ) : (
                r.open
              )}
            </td>
            <td className="py-1.5 pl-3 text-right tabular-nums">{r.resolved}</td>
            <td className="py-1.5 pl-3 text-right tabular-nums">{formatPercent(r.aiShare)}</td>
            <td className="py-1.5 pl-3 text-right tabular-nums">{formatDuration(r.firstResponse)}</td>
            <td className="py-1.5 pl-3 text-right tabular-nums">{formatDuration(r.resolution)}</td>
            <td className="py-1.5 pl-3 text-right tabular-nums" title={r.slaTitle}>{formatPercent(r.sla)}</td>
            <td className={cn("py-1.5 pl-3 text-right tabular-nums", r.breaches > 0 && "font-medium")}>{r.breaches}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
