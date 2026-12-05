"use client";

// A metric over time: one line per series (up to four groups plus "Other"),
// all on one axis, hand-drawn in SVG (Rule 13). Hover, touch or the arrow
// keys move a crosshair with one tooltip listing every series; the same
// numbers are in the table view for screen readers.
//
// A bucket with nothing to measure (a rate with no tickets) is a gap in the
// line, not a dip to zero, so the chart never invents a value.

import { useId, useState } from "react";
import { seriesColor } from "@/components/reports/chart-colors";
import { axisTicks, formatBucket, formatValue } from "@/lib/reports/format";
import type { MetricUnit } from "@/lib/reports/catalog";
import type { Cell } from "@/lib/services/reports";
import { OTHER_GROUP } from "@/lib/reports/groups";
import { linePath, lonePoints } from "./geometry";
import { useWidth } from "./use-width";

const HEIGHT = 240;
const PAD = { top: 12, right: 96, bottom: 26, left: 44 };

export type SeriesData = {
  series: { key: string | null; label: string }[];
  points: { bucket: string; cells: Cell[] }[];
  unit: MetricUnit;
  interval: "day" | "week" | "month";
};

export function LineChart({ data, label }: { data: SeriesData; label: string }) {
  const [wrap, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const tableId = useId();
  const { series, points, unit, interval } = data;

  const values = points.flatMap((p) => p.cells.map((c) => c.value ?? 0));
  const ticks = axisTicks(unit, Math.max(...values, 0));
  const top = ticks[ticks.length - 1].value || 1;
  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (points.length <= 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const colorOf = (s: number) => seriesColor(s, series[s].key === OTHER_GROUP);

  // One path per series; a null value lifts the pen so the gap shows.
  const valuesOf = (s: number) => points.map((p) => p.cells[s]?.value);
  const path = (s: number) => linePath(valuesOf(s), x, y);

  // About one date label per 110px, always including the first and last.
  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(plotW / 110))));
  const xLabels = points.map((p, i) => ({ i, p })).filter(({ i }) => i % labelEvery === 0 || i === points.length - 1);
  if (xLabels.length > 1 && xLabels[xLabels.length - 1].i - xLabels[xLabels.length - 2].i < labelEvery / 2) xLabels.splice(-2, 1);

  // Direct labels at the line ends, only when no two would overlap (the legend always names every series).
  const lastIndex = points.length - 1;
  const ends = series.map((_, s) => {
    const v = points[lastIndex]?.cells[s]?.value;
    return v === null || v === undefined ? null : y(v);
  });
  const placed = ends.filter((e): e is number => e !== null).sort((a, b) => a - b);
  const endLabelsFit = placed.length > 0 && placed.every((e, i) => i === 0 || e - placed[i - 1] >= 14);

  const pick = (clientX: number) => {
    const rect = wrap.current?.getBoundingClientRect();
    if (!rect || points.length === 0) return;
    const rel = clientX - rect.left - PAD.left;
    const i = points.length <= 1 ? 0 : Math.round((rel / plotW) * (points.length - 1));
    setActive(Math.min(points.length - 1, Math.max(0, i)));
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!points.length) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const step = e.key === "ArrowRight" ? 1 : -1;
      setActive((cur) => Math.min(points.length - 1, Math.max(0, (cur ?? (step > 0 ? -1 : points.length)) + step)));
    } else if (e.key === "Escape") setActive(null);
  };

  const current = active !== null ? points[active] : null;
  const tooltipLeft = active !== null ? Math.min(Math.max(x(active), 90), width - 90) : 0;

  return (
    <div>
      {series.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[0.78rem] text-muted-foreground" aria-label="Legend">
          {series.map((s, i) => (
            <li key={s.key ?? "(none)"} className="flex items-center gap-1.5">
              <span aria-hidden className="h-0.5 w-4 rounded-full" style={{ background: colorOf(i) }} />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <div ref={wrap} className="relative">
        <svg
          width={width}
          height={HEIGHT}
          // Until the real width is measured (the server guesses), scale to fit rather than overflow.
          viewBox={`0 0 ${width} ${HEIGHT}`}
          role="img"
          aria-label={`${label}. Use the left and right arrow keys to read each ${interval}; the table view has every value.`}
          aria-describedby={tableId}
          tabIndex={0}
          onKeyDown={onKey}
          onPointerMove={(e) => pick(e.clientX)}
          onPointerDown={(e) => pick(e.clientX)}
          onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
          onBlur={() => setActive(null)}
          className="block h-auto max-w-full touch-pan-y rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {/* Recessive hairline grid; the baseline a step stronger. */}
          {ticks.map((t) => (
            <g key={t.value}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t.value)} y2={y(t.value)} className={t.value === 0 ? "stroke-muted-foreground/40" : "stroke-border"} />
              <text x={PAD.left - 8} y={y(t.value)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[11px] tabular-nums">
                {t.label}
              </text>
            </g>
          ))}
          {xLabels.map(({ i, p }) => (
            <text key={p.bucket} x={x(i)} y={HEIGHT - 6} textAnchor={i === 0 ? "start" : i === lastIndex ? "end" : "middle"} className="fill-muted-foreground text-[11px]">
              {formatBucket(p.bucket, interval)}
            </text>
          ))}

          {series.map((s, i) => (
            <path key={s.key ?? "(none)"} d={path(i)} fill="none" stroke={colorOf(i)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {/* A lone point (no neighbour to join) still needs a mark. */}
          {series.map((s, i) =>
            lonePoints(valuesOf(i)).map((j) => (
              <circle key={`${s.key}-${points[j].bucket}`} cx={x(j)} cy={y(points[j].cells[i].value!)} r={3} fill={colorOf(i)} />
            )),
          )}

          {endLabelsFit &&
            series.map((s, i) =>
              ends[i] === null ? null : (
                <text key={s.key ?? "(none)"} x={x(lastIndex) + 8} y={ends[i]!} dy="0.32em" className="fill-foreground text-[11px]">
                  {series.length > 1 ? `${truncate(s.label, 10)} ` : ""}
                  {formatValue(unit, points[lastIndex].cells[i].value)}
                </text>
              ),
            )}

          {current && active !== null && (
            <g aria-hidden>
              <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + plotH} className="stroke-muted-foreground/60" />
              {series.map((s, i) => {
                const v = current.cells[i]?.value;
                if (v === null || v === undefined) return null;
                // A ring in the card colour keeps overlapping dots readable.
                return <circle key={s.key ?? "(none)"} cx={x(active)} cy={y(v)} r={4.5} fill={colorOf(i)} className="stroke-card" strokeWidth={2} />;
              })}
            </g>
          )}
        </svg>

        {current && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 min-w-36 -translate-x-1/2 rounded-lg border bg-popover px-2.5 py-2 text-[0.75rem] shadow-md transition-[left] duration-75 ease-out"
            style={{ left: tooltipLeft }}
          >
            <p className="font-medium">{formatBucket(current.bucket, interval, true)}</p>
            {series.map((s, i) => (
              <p key={s.key ?? "(none)"} className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
                <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: colorOf(i) }} />
                <span className="truncate">{s.label}</span>
                <span className="ml-auto pl-3 font-medium text-foreground tabular-nums">{formatValue(unit, current.cells[i]?.value ?? null)}</span>
              </p>
            ))}
          </div>
        )}
      </div>
      <SeriesTable id={tableId} data={data} />
    </div>
  );
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Every value of a chart over time, behind a "Show as table" toggle. */
export function SeriesTable({ id, data, open }: { id?: string; data: SeriesData; open?: boolean }) {
  const { series, points, unit, interval } = data;
  return (
    <details className="group mt-2" open={open}>
      <summary className="press inline-flex h-11 cursor-pointer list-none items-center rounded-md text-[0.78rem] text-muted-foreground outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground">
        <span className="group-open:hidden">Show as table</span>
        <span className="hidden group-open:inline">Hide table</span>
      </summary>
      <div className="max-h-72 overflow-auto rounded-lg border">
        <table id={id} className="w-full text-[0.8rem]">
          <thead className="sticky top-0 bg-card text-left text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-1.5 font-medium">{interval === "week" ? "Week of" : interval === "month" ? "Month" : "Day"}</th>
              {series.map((s) => (
                <th key={s.key ?? "(none)"} scope="col" className="px-3 py-1.5 text-right font-medium">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {points.map((p) => (
              <tr key={p.bucket}>
                <th scope="row" className="px-3 py-1.5 text-left font-normal">{formatBucket(p.bucket, interval, true)}</th>
                {p.cells.map((c, i) => (
                  <td key={i} className={c.value === null || c.value === 0 ? "px-3 py-1.5 text-right text-muted-foreground tabular-nums" : "px-3 py-1.5 text-right tabular-nums"}>
                    {formatValue(unit, c.value)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
