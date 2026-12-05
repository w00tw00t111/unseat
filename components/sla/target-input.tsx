"use client";

// One SLA target: an amount and a unit (minutes, hours or working days), or
// no target. Targets are stored in business minutes; "1 day" means one
// working day of the policy's calendar (540 minutes for 08:00-17:00).

import { useState } from "react";
import { Input, Select } from "@/components/shell/form-controls";
import { cn } from "@/lib/utils";

type Unit = "none" | "m" | "h" | "d";

function split(minutes: number | null, dayMinutes: number): { amount: string; unit: Unit } {
  if (!minutes) return { amount: "", unit: "none" };
  if (minutes % dayMinutes === 0) return { amount: String(minutes / dayMinutes), unit: "d" };
  if (minutes % 60 === 0) return { amount: String(minutes / 60), unit: "h" };
  return { amount: String(minutes), unit: "m" };
}

function toMinutes(amount: string, unit: Unit, dayMinutes: number): number | null {
  if (unit === "none") return null;
  const n = Number(amount.replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return 0; // the server explains what's wrong
  const factor = unit === "d" ? dayMinutes : unit === "h" ? 60 : 1;
  return Math.round(n * factor);
}

export function TargetInput({
  id,
  label,
  value,
  onChange,
  dayMinutes,
  error,
}: {
  id: string;
  label: string;
  value: number | null;
  onChange: (minutes: number | null) => void;
  dayMinutes: number;
  error?: string;
}) {
  const [draft, setDraft] = useState(() => split(value, dayMinutes));
  const update = (next: { amount: string; unit: Unit }) => {
    setDraft(next);
    onChange(toMinutes(next.amount, next.unit, dayMinutes));
  };

  return (
    <div className="grid gap-1">
      <div className="flex gap-1.5">
        <Input
          id={id}
          inputMode="decimal"
          aria-label={`${label} amount`}
          value={draft.unit === "none" ? "" : draft.amount}
          disabled={draft.unit === "none"}
          placeholder={draft.unit === "none" ? "–" : "0"}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => update({ ...draft, amount: e.target.value })}
          className={cn("w-16 text-right tabular-nums sm:w-14", draft.unit === "none" && "bg-muted")}
        />
        <Select
          aria-label={`${label} unit`}
          value={draft.unit}
          onChange={(e) => {
            const unit = e.target.value as Unit;
            update({ amount: draft.amount || (unit === "none" ? "" : "1"), unit });
          }}
          className="w-auto min-w-0 flex-1 sm:max-w-36"
        >
          <option value="m">minutes</option>
          <option value="h">hours</option>
          <option value="d">work days</option>
          <option value="none">no target</option>
        </Select>
      </div>
      {error && (
        <p id={`${id}-error`} className="text-[0.75rem] text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
