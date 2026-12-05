"use client";

// Tickets created and resolved over time: two lines on one axis (same unit,
// so one scale), hand-drawn in SVG rather than pulling in a chart library
// (Rule 13). Hover, touch or the arrow keys move a crosshair with a tooltip;
// the same numbers are in a table under the chart for screen readers.

import { useEffect, useId, useRef, useState } from "react";
import { niceTicks } from "@/lib/reports/format";
import type { Volume } from "@/lib/services/reports";
import { cn } from "@/lib/utils";

const HEIGHT = 220;
const PAD = { top: 12, right: 72, bottom: 26, left: 34 };

const SERIES = [
  { key: "created", label: "Created", color: "var(--series-1)" },
  { key: "resolved", label: "Resolved", color: "var(--series-2)" },
] as const;

function formatBucket(iso: string, interval: Volume["interval"], long = false): string {
  const date = new Date(`${iso}T00:00:00Z`);
  const text = date.toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC", ...(long ? { year: "numeric" } : {}) });
  return interval === "week" ? (long ? `Week of ${text}` : text) : text;
}

export function VolumeChart({ volume }: { volume: Volume }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);
  const tableId = useId();

  // Draw at the real width so text stays crisp and never stretches.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.round(entry.contentRect.width))));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const points = volume.points;
  const max = Math.max(1, ...points.map((p) => Math.max(p.created, p.resolved)));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];
  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (points.length <= 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const path = (key: "created" | "resolved") => points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join("");

  // About one date label per 110px, always including the first and last.
  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(plotW / 110))));
  const xLabels = points.map((p, i) => ({ i, p })).filter(({ i }) => i % labelEvery === 0 || i === points.length - 1);
  if (xLabels.length > 1 && xLabels[xLabels.length - 1].i - xLabels[xLabels.length - 2].i < labelEvery / 2) xLabels.splice(-2, 1);

  // Direct labels at the line ends, unless they would overlap (the legend still names both).
  const last = points[points.length - 1];
  const endY = last ? SERIES.map((s) => y(last[s.key])) : [];
  const showEndLabels = last && Math.abs(endY[0] - endY[1]) >= 14;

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
  const tooltipLeft = active !== null ? Math.min(Math.max(x(active), 80), width - 80) : 0;

  return (
    <div>
      <ul className="mb-2 flex gap-4 text-[0.78rem] text-muted-foreground" aria-label="Legend">
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className="h-0.5 w-4 rounded-full" style={{ background: s.color }} />
            {s.label}
          </li>
        ))}
      </ul>
      <div ref={wrap} className="relative">
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={`Tickets created and resolved per ${volume.interval}. Use the left and right arrow keys to read each ${volume.interval}; the table below has every value.`}
          aria-describedby={tableId}
          tabIndex={0}
          onKeyDown={onKey}
          onPointerMove={(e) => pick(e.clientX)}
          onPointerDown={(e) => pick(e.clientX)}
          onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
          onBlur={() => setActive(null)}
          className="block touch-pan-y rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {/* Recessive grid and axis. */}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="stroke-border" strokeDasharray={t === 0 ? undefined : "2 4"} />
              <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[11px] tabular-nums">
                {t}
              </text>
            </g>
          ))}
          {xLabels.map(({ i, p }) => (
            <text key={p.bucket} x={x(i)} y={HEIGHT - 6} textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"} className="fill-muted-foreground text-[11px]">
              {formatBucket(p.bucket, volume.interval)}
            </text>
          ))}

          {SERIES.map((s) => (
            <path key={s.key} d={path(s.key)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}

          {showEndLabels &&
            SERIES.map((s, n) => (
              <text key={s.key} x={x(points.length - 1) + 8} y={endY[n]} dy="0.32em" className="fill-foreground text-[11px]">
                {s.label} {last[s.key]}
              </text>
            ))}

          {current && active !== null && (
            <g aria-hidden>
              <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + plotH} className="stroke-muted-foreground/60" />
              {SERIES.map((s) => (
                // A ring in the card colour keeps overlapping dots readable.
                <circle key={s.key} cx={x(active)} cy={y(current[s.key])} r={4.5} fill={s.color} className="stroke-card" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>

        {current && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-lg border bg-popover px-2.5 py-2 text-[0.75rem] shadow-md transition-[left] duration-75 ease-out"
            style={{ left: tooltipLeft }}
          >
            <p className="font-medium">{formatBucket(current.bucket, volume.interval, true)}</p>
            {SERIES.map((s) => (
              <p key={s.key} className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
                <span aria-hidden className="size-2 rounded-full" style={{ background: s.color }} />
                {s.label}
                <span className="ml-auto pl-3 font-medium text-foreground tabular-nums">{current[s.key]}</span>
              </p>
            ))}
          </div>
        )}
      </div>

      <details className="group mt-2">
        <summary className="press inline-flex h-11 cursor-pointer list-none items-center rounded-md text-[0.78rem] text-muted-foreground outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground">
          <span className="group-open:hidden">Show as table</span>
          <span className="hidden group-open:inline">Hide table</span>
        </summary>
        <div className="max-h-64 overflow-auto rounded-lg border">
          <table id={tableId} className="w-full text-[0.8rem]">
            <thead className="sticky top-0 bg-card text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-1.5 font-medium">{volume.interval === "week" ? "Week of" : "Day"}</th>
                <th className="px-3 py-1.5 text-right font-medium">Created</th>
                <th className="px-3 py-1.5 text-right font-medium">Resolved</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {points.map((p) => (
                <tr key={p.bucket} className={cn(p.created + p.resolved === 0 && "text-muted-foreground")}>
                  <td className="px-3 py-1.5">{formatBucket(p.bucket, volume.interval, true)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{p.created}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{p.resolved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
