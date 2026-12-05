"use client";

// A row of mutually exclusive choices (chart type, interval) built from real
// radio buttons, so arrow keys, screen readers and forms work for free.

import { useId } from "react";
import { cn } from "@/lib/utils";

export function Segmented<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
  disabled,
}: {
  legend: string;
  name: string;
  value: T;
  options: { value: T; label: string; icon?: React.ReactNode; disabled?: boolean }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  // Radios outside a form share a group by name across the whole document,
  // including pages Next keeps hidden for Back, so the name must be unique.
  const group = `${name}-${useId()}`;
  return (
    <fieldset disabled={disabled} className="grid gap-1.5 disabled:opacity-60">
      <legend className="mb-1.5 text-[0.82rem] leading-snug">{legend}</legend>
      <div className="flex flex-wrap gap-1 rounded-lg border bg-muted/40 p-1">
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              "press relative flex h-11 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-[0.8rem] text-muted-foreground transition-colors duration-150 select-none sm:h-8",
              "has-checked:bg-card has-checked:text-foreground has-checked:shadow-sm has-checked:ring-1 has-checked:ring-border has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
              "has-disabled:cursor-not-allowed has-disabled:opacity-50",
              "[@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
            )}
          >
            <input
              type="radio"
              name={group}
              value={o.value}
              checked={value === o.value}
              disabled={o.disabled}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {o.icon}
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
