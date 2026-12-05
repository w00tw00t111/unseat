"use client";

// The value box of one condition or set-field action. What it shows depends
// on the field's type and the operator: a dropdown for options, a date box
// for dates, toggle chips for "is any of", a yes/no choice for checkboxes.

import { Input, Select } from "@/components/shell/form-controls";
import type { FieldInfo, Op } from "@/lib/workflows/conditions";
import { cn } from "@/lib/utils";

export type Agent = { id: string; name: string; email: string };

type Scalar = string | number | boolean | null;
export type PickerValue = Scalar | Scalar[] | undefined;

/** True when this operator on this field takes several values. */
export function takesList(field: FieldInfo, op: Op): boolean {
  return op === "in" || op === "not_in" || (field.type === "list" && op === "eq");
}

/** A sensible starting value when the field or operator changes. */
export function defaultValue(field: FieldInfo, op: Op, agents: Agent[]): PickerValue {
  if (op === "is_empty" || op === "is_not_empty") return undefined;
  if (op === "changed_to") return undefined; // "changed to anything" until a value is picked
  if (takesList(field, op)) return [];
  if (field.type === "boolean") return true;
  if (field.type === "user") return agents[0]?.id ?? "";
  if (field.options?.length && field.type !== "list") return field.options[0].value;
  return "";
}

/** Options to choose from, if this field has a fixed set (people count as options). */
function choicesFor(field: FieldInfo, agents: Agent[]): { value: string; label: string }[] | null {
  if (field.type === "user") return agents.map((a) => ({ value: a.id, label: a.name || a.email }));
  if (field.type === "boolean") return [{ value: "true", label: "Yes" }, { value: "false", label: "No" }];
  return field.options?.length ? field.options : null;
}

export function ValuePicker({
  id,
  field,
  op,
  value,
  onChange,
  agents,
  invalid,
  label,
}: {
  id: string;
  field: FieldInfo;
  op: Op;
  value: PickerValue;
  onChange: (value: PickerValue) => void;
  agents: Agent[];
  invalid?: boolean;
  /** Accessible name, e.g. "Value for condition 2". */
  label: string;
}) {
  if (op === "is_empty" || op === "is_not_empty") return null;
  const choices = choicesFor(field, agents);

  // Several values: toggle chips for fixed options, a comma list otherwise.
  if (takesList(field, op)) {
    const list = Array.isArray(value) ? value.map(String) : [];
    if (choices) {
      return (
        <div role="group" aria-label={label} className="flex min-h-9 flex-wrap items-center gap-1.5">
          {choices.map((choice) => {
            const on = list.includes(choice.value);
            return (
              <button
                key={choice.value}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(on ? list.filter((v) => v !== choice.value) : [...list, choice.value])}
                className={cn(
                  "press h-11 rounded-md border px-2.5 text-[0.8rem] outline-none focus-visible:ring-3 focus-visible:ring-ring/40 sm:h-8",
                  on ? "border-primary bg-primary text-primary-foreground" : "bg-card text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary",
                  invalid && !on && "border-destructive/60",
                )}
              >
                {choice.label}
              </button>
            );
          })}
        </div>
      );
    }
    return (
      <Input
        id={id}
        aria-label={`${label} (separate with commas)`}
        aria-invalid={invalid || undefined}
        placeholder="One, another"
        defaultValue={list.join(", ")}
        onChange={(e) =>
          onChange(
            e.target.value
              .split(",")
              .map((v) => v.trim())
              .filter(Boolean),
          )
        }
      />
    );
  }

  // One value from a fixed set.
  if (choices && field.type !== "list") {
    const current = value === undefined || value === null ? "" : String(value);
    return (
      <Select
        id={id}
        aria-label={label}
        aria-invalid={invalid || undefined}
        value={current}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === "") return onChange(undefined);
          onChange(field.type === "boolean" ? raw === "true" : raw);
        }}
      >
        {op === "changed_to" && <option value="">anything</option>}
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </Select>
    );
  }

  // A list field with options, one value (contains / changed to).
  if (choices && field.type === "list") {
    return (
      <Select id={id} aria-label={label} aria-invalid={invalid || undefined} value={value == null ? "" : String(value)} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{op === "changed_to" ? "anything" : "Choose…"}</option>
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </Select>
    );
  }

  // Free entry: numbers, dates, text.
  const inputType = field.type === "number" ? "number" : field.type === "date" ? "date" : "text";
  return (
    <Input
      id={id}
      type={inputType}
      inputMode={field.type === "number" ? "decimal" : undefined}
      aria-label={label}
      aria-invalid={invalid || undefined}
      placeholder={op === "changed_to" ? "anything" : field.type === "date" ? undefined : "Value"}
      value={value === undefined || value === null ? "" : String(value)}
      onChange={(e) => {
        const raw = e.target.value;
        if (raw === "") return onChange(op === "changed_to" ? undefined : "");
        onChange(field.type === "number" ? Number(raw) : raw);
      }}
    />
  );
}
