"use client";

// The conflict table: one row per field where the tickets differ, one
// column per ticket. Each row is a radio group, so the agent can keep any
// ticket's value; the default (marked) follows the merge rules. A computed
// default (all options combined, or "reopened") has its own first choice.
// Arrow keys move within a row, Tab moves between rows (native radios).

import type { MergePreviewRow } from "@/lib/services/ticket-merge";
import { cn } from "@/lib/utils";

export function MergeFieldTable({
  rows,
  numbers,
  choices,
  onChoose,
}: {
  rows: MergePreviewRow[];
  /** Column order: the primary first. */
  numbers: number[];
  /** Row field -> chosen ticket number. Missing: the default. */
  choices: Record<string, number>;
  onChoose: (field: string, number: number | null) => void;
}) {
  if (rows.length === 0)
    return (
      <p className="text-[0.82rem] text-muted-foreground">
        The tickets agree on every field. Nothing to choose.
      </p>
    );
  const hasComputed = rows.some((r) => r.defaultNumber === null);

  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[32rem] border-collapse text-[0.8rem]">
        <caption className="sr-only">
          Fields that differ: choose which ticket&apos;s value the merged ticket
          keeps
        </caption>
        <thead>
          <tr className="border-b bg-secondary/40 text-left text-[0.72rem] text-muted-foreground">
            <th scope="col" className="px-3 py-2 font-medium">
              Field
            </th>
            {hasComputed && (
              <th scope="col" className="px-2 py-2 font-medium">
                Combined
              </th>
            )}
            {numbers.map((n, i) => (
              <th
                key={n}
                scope="col"
                className="px-2 py-2 font-mono font-medium"
              >
                #{n}
                {i === 0 && (
                  <span className="ml-1 font-sans text-[0.68rem]">
                    (primary)
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const chosen = choices[row.field] ?? row.defaultNumber;
            const name = `merge-${row.field}`;
            return (
              <tr
                key={row.field}
                className="border-b last:border-b-0 align-top"
              >
                <th scope="row" className="px-3 py-2 text-left font-medium">
                  {row.label}
                  <span className="block text-[0.7rem] font-normal text-muted-foreground">
                    {row.reason}
                  </span>
                </th>
                {hasComputed && (
                  <td className="px-2 py-1.5">
                    {row.defaultNumber === null && (
                      <Choice
                        name={name}
                        checked={chosen === null}
                        onChange={() => onChoose(row.field, null)}
                        label={row.defaultDisplay}
                        isDefault
                      />
                    )}
                  </td>
                )}
                {numbers.map((n) => {
                  const option = row.options.find((o) => o.number === n);
                  return (
                    <td key={n} className="px-2 py-1.5">
                      <Choice
                        name={name}
                        checked={chosen === n}
                        onChange={() =>
                          onChoose(
                            row.field,
                            n === row.defaultNumber ? null : n,
                          )
                        }
                        label={option?.display || "Empty"}
                        empty={!option?.display}
                        isDefault={n === row.defaultNumber}
                      />
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Choice({
  name,
  checked,
  onChange,
  label,
  empty,
  isDefault,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  label: string;
  empty?: boolean;
  isDefault?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex min-h-11 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 transition-colors sm:min-h-0",
        checked
          ? "bg-secondary"
          : "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/50",
      )}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onChange}
        className="mt-0.5 size-3.5 shrink-0 accent-[var(--primary)]"
      />
      <span
        className={cn("break-words", empty && "text-muted-foreground italic")}
      >
        {label}
        {isDefault && <span className="sr-only"> (default)</span>}
      </span>
    </label>
  );
}
