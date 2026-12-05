"use client";

// One input for one custom field, picked by the field's type. It reports a
// typed value (or null to clear) through onCommit: right away for selects and
// checkboxes, on blur or Enter for typed values, so the sidebar saves each
// change as it happens. The server validates again with lib/fields.

import { useState } from "react";
import { Input, Select } from "@/components/shell/form-controls";
import type { FieldDefForSchema } from "@/lib/fields/schema";

export type FieldInputProps = {
  id: string;
  def: FieldDefForSchema;
  value: unknown;
  people: { id: string; name: string }[];
  disabled?: boolean;
  onCommit: (value: unknown) => void;
};

/** Typed value from what's in a text box; null when empty. */
function parseTyped(def: FieldDefForSchema, raw: string): unknown {
  const value = raw.trim();
  if (!value) return null;
  if (def.type === "number" || def.type === "decimal") {
    const n = Number(value);
    return Number.isFinite(n) ? n : value; // let the server explain a bad number
  }
  return value;
}

export function FieldInput({ id, def, value, people, disabled, onCommit }: FieldInputProps) {
  // Each input keeps its own state, so a choice shows at once while it saves.
  // The parent remounts it (via key) with the saved value afterwards.
  const [text, setText] = useState(value === null || value === undefined ? "" : String(value));
  const [picked, setPicked] = useState<string[]>(Array.isArray(value) ? (value as string[]) : []);

  switch (def.type) {
    case "dropdown":
      return (
        <Select id={id} defaultValue={typeof value === "string" ? value : ""} disabled={disabled} onChange={(e) => onCommit(e.target.value || null)} className="w-full">
          <option value="">Not set</option>
          {def.options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
      );
    case "agent":
      return (
        <Select id={id} defaultValue={typeof value === "string" ? value : ""} disabled={disabled} onChange={(e) => onCommit(e.target.value || null)} className="w-full">
          <option value="">Not set</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </Select>
      );
    case "multiselect": {
      return (
        <fieldset id={id} disabled={disabled} className="flex flex-wrap gap-1.5">
          <legend className="sr-only">{def.label}</legend>
          {def.options.map((o) => {
            const on = picked.includes(o.value);
            return (
              <label
                key={o.value}
                className="press inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-md border bg-card px-2.5 text-[0.8rem] has-checked:border-link/50 has-checked:bg-link/10 has-checked:text-link has-focus-visible:ring-2 has-focus-visible:ring-ring sm:h-8"
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={on}
                  onChange={() => {
                    const next = on ? picked.filter((v) => v !== o.value) : [...picked, o.value];
                    setPicked(next);
                    onCommit(next.length ? next : null);
                  }}
                />
                {o.label}
              </label>
            );
          })}
        </fieldset>
      );
    }
    case "checkbox":
      return (
        <label className="inline-flex min-h-11 items-center gap-2 text-[0.85rem] sm:min-h-8">
          <input
            id={id}
            type="checkbox"
            disabled={disabled}
            defaultChecked={value === true}
            onChange={(e) => onCommit(e.target.checked)}
            className="size-4 accent-[var(--primary)]"
          />
          Yes
        </label>
      );
    default: {
      const type = def.type === "date" ? "date" : def.type === "url" ? "url" : def.type === "number" || def.type === "decimal" ? "number" : "text";
      const commit = () => {
        const next = parseTyped(def, text);
        if (JSON.stringify(next) !== JSON.stringify(value ?? null)) onCommit(next);
      };
      return (
        <Input
          id={id}
          type={type}
          step={def.type === "decimal" ? "any" : undefined}
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
          className="w-full"
        />
      );
    }
  }
}
