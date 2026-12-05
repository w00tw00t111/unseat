"use client";

// One metric over time as columns: good for counts per day, week or month.
// Columns are at most 24px wide with a 2px gap, rounded only at the top
// (the end that carries the value). Hover, touch or the arrow keys pick a
// column and show its value; the table view has every value.

import { useId, useState } from "react";
import { axisTicks, formatBucket, formatValue } from "@/lib/reports/format";
import { SeriesTable, type SeriesData } from "./line-chart";
import { useWidth } from "./use-width";

const HEIGHT = 240;
const PAD = { top: 18, right: 12, bottom: 26, left: 44 };

export function ColumnChart({ data, label }: { data: SeriesData; label: string }) {
  const [wrap, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const tableId = useId();
  const { points, unit, interval } = data;

  const values = points.map((p) => p.cells[0]?.value ?? 0);
  const ticks = axisTicks(unit, Math.max(...values, 0));
  const top = ticks[ticks.length - 1].value || 1;
  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const slot = plotW / Math.max(1, points.length);
  const barW = Math.max(1, Math.min(24, slot - 2));
  const xMid = (i: number) => PAD.left + slot * i + slot / 2;
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const peak = values.indexOf(Math.max(...values));

  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(plotW / 110))));

  const onKey = (e: React.KeyboardEvent) => {
    if (!points.length) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const step = e.key === "ArrowRight" ? 1 : -1;
      setActive((cur) => Math.min(points.length - 1, Math.max(0, (cur ?? (step > 0 ? -1 : points.length)) + step)));
    } else if (e.key === "Escape") setActive(null);
  };
  const pick = (clientX: number) => {
    const rect = wrap.current?.getBoundingClientRect();
    if (!rect || points.length === 0) return;
    setActive(Math.min(points.length - 1, Math.max(0, Math.floor((clientX - rect.left - PAD.left) / slot))));
  };

  const current = active !== null ? points[active] : null;

  return (
    <div>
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
          {ticks.map((t) => (
            <g key={t.value}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t.value)} y2={y(t.value)} className={t.value === 0 ? "stroke-muted-foreground/40" : "stroke-border"} />
              <text x={PAD.left - 8} y={y(t.value)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[11px] tabular-nums">
                {t.label}
              </text>
            </g>
          ))}
          {points.map((p, i) => {
            const v = p.cells[0]?.value;
            if (!v) return null;
            const h = plotH - (y(v) - PAD.top);
            const r = Math.min(4, barW / 2, h);
            const x0 = xMid(i) - barW / 2;
            const y0 = y(v);
            // Rounded top corners, square at the baseline.
            const d = `M${x0},${y0 + h}V${y0 + r}Q${x0},${y0} ${x0 + r},${y0}H${x0 + barW - r}Q${x0 + barW},${y0} ${x0 + barW},${y0 + r}V${y0 + h}Z`;
            return <path key={p.bucket} d={d} fill="var(--series-1)" opacity={active === null || active === i ? 1 : 0.55} />;
          })}
          {/* The one direct label: the peak, on its cap. */}
          {values[peak] > 0 && active === null && (
            <text x={xMid(peak)} y={y(values[peak]) - 5} textAnchor="middle" className="fill-foreground text-[11px] tabular-nums">
              {formatValue(unit, values[peak])}
            </text>
          )}
          {points.map((p, i) =>
            i % labelEvery === 0 || i === points.length - 1 ? (
              <text key={p.bucket} x={xMid(i)} y={HEIGHT - 6} textAnchor="middle" className="fill-muted-foreground text-[11px]">
                {formatBucket(p.bucket, interval)}
              </text>
            ) : null,
          )}
        </svg>
        {current && active !== null && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-lg border bg-popover px-2.5 py-2 text-[0.75rem] shadow-md"
            style={{ left: Math.min(Math.max(xMid(active), 80), width - 80) }}
          >
            <p className="text-[0.95rem] font-semibold tabular-nums">{formatValue(unit, current.cells[0]?.value ?? null)}</p>
            <p className="text-muted-foreground">{formatBucket(current.bucket, interval, true)}</p>
          </div>
        )}
      </div>
      <SeriesTable id={tableId} data={data} />
    </div>
  );
}
