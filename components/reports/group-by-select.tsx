"use client";

// "Group by" for the breakdown table: any built-in or custom field (Rule 7).
// A small GET form that carries the page's other filters along as hidden
// inputs, so changing the grouping keeps everything else.

import { useRef } from "react";
import { Select } from "@/components/shell/form-controls";
import { useSubmitEarlyChanges } from "./use-early-changes";

export function GroupBySelect({
  value,
  keep,
  options,
}: {
  value: string;
  /** The current URL's other parameters, as [name, value] pairs. */
  keep: [string, string][];
  options: { value: string; label: string }[];
}) {
  const form = useRef<HTMLFormElement>(null);
  useSubmitEarlyChanges(form);
  return (
    <form ref={form} action="/reports#breakdown" className="flex items-center gap-2">
      {keep.map(([name, v], i) => (
        <input key={`${name}-${i}`} type="hidden" name={name} value={v} />
      ))}
      <label htmlFor="report-group-by" className="text-[0.78rem] text-muted-foreground">
        Group by
      </label>
      <Select id="report-group-by" name="groupBy" defaultValue={value} onChange={() => form.current?.requestSubmit()} className="w-auto sm:min-w-36">
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </Select>
      <noscript>
        <button type="submit" className="text-[0.78rem] underline">Group breakdown</button>
      </noscript>
    </form>
  );
}
