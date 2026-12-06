"use client";

// Find the tickets to merge with: "Suggested" first (the same requester's
// open tickets, and AI duplicate suggestions), then search by number,
// subject or requester. One pick (a radio) when choosing where this ticket
// goes, several (checkboxes, at most 10) when bringing tickets in.

import { Search } from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";
import { mergeCandidatesAction } from "@/app/(app)/tickets/[number]/merge-actions";
import { FormMessage, Input } from "@/components/shell/form-controls";
import type { MergeCandidateDto } from "@/lib/services/ticket-merge-read";
import { cn } from "@/lib/utils";
import { StatusChip } from "../chips";
import {
  CHECKBOX,
  PRIMARY,
  SECONDARY,
  SECTION_LABEL,
} from "../split/dialog-styles";

/** The service's cap on secondaries per merge. */
const MAX_PICKS = 10;

export function MergePicker({
  number,
  multiple,
  onPick,
  onCancel,
}: {
  number: number;
  multiple: boolean;
  onPick: (numbers: number[]) => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<MergeCandidateDto[] | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searching, start] = useTransition();

  // Search as the agent types, a moment after they pause.
  useEffect(() => {
    const timer = setTimeout(
      () =>
        start(async () => {
          const result = await mergeCandidatesAction(number, query);
          if (result.ok) {
            setItems(result.data);
            setError(null);
          } else setError(result.message);
        }),
      query ? 250 : 0,
    );
    return () => clearTimeout(timer);
  }, [number, query]);

  const toggle = (n: number) => {
    if (!multiple) return setPicked([n]);
    setPicked((list) =>
      list.includes(n)
        ? list.filter((x) => x !== n)
        : list.length >= MAX_PICKS
          ? list
          : [...list, n],
    );
  };
  const suggested = items?.filter((i) => i.suggested) ?? [];
  const found = items?.filter((i) => !i.suggested) ?? [];

  const group = (label: string, list: MergeCandidateDto[]) =>
    list.length > 0 && (
      <fieldset className="grid gap-1">
        <legend className={cn(SECTION_LABEL, "mb-1")}>{label}</legend>
        {list.map((t) => (
          <label
            key={t.number}
            className={cn(
              "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors sm:min-h-10",
              picked.includes(t.number)
                ? "border-ring bg-secondary/60"
                : "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/40",
            )}
          >
            <input
              type={multiple ? "checkbox" : "radio"}
              name={`${ids}-pick`}
              checked={picked.includes(t.number)}
              onChange={() => toggle(t.number)}
              disabled={
                multiple &&
                !picked.includes(t.number) &&
                picked.length >= MAX_PICKS
              }
              className={CHECKBOX}
            />
            <span className="w-14 shrink-0 font-mono text-[0.75rem] text-muted-foreground">
              #{t.number}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[0.85rem] font-medium">
                {t.subject}
              </span>
              <span className="block truncate text-[0.75rem] text-muted-foreground">
                {t.requesterName}
              </span>
            </span>
            <StatusChip
              status={t.status as Parameters<typeof StatusChip>[0]["status"]}
            />
          </label>
        ))}
      </fieldset>
    );

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (picked.length) onPick(picked);
      }}
    >
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <label htmlFor={`${ids}-q`} className="sr-only">
          Search tickets by number, subject or requester
        </label>
        <Input
          id={`${ids}-q`}
          type="search"
          autoComplete="off"
          autoFocus
          placeholder="Number, subject or requester"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="pl-9"
        />
      </div>

      <div
        className="grid max-h-[22rem] gap-3 overflow-y-auto"
        aria-busy={searching}
      >
        {group("Suggested", suggested)}
        {group("Matches", found)}
        {items && items.length === 0 && (
          <p className="py-6 text-center text-[0.82rem] text-muted-foreground">
            {query
              ? "No open tickets match. Closed and merged tickets can't be merged."
              : "No suggestions. Search for a ticket above."}
          </p>
        )}
        {!items && !error && (
          <p className="py-6 text-center text-[0.82rem] text-muted-foreground">
            Looking for related tickets…
          </p>
        )}
      </div>

      {error && <FormMessage tone="error">{error}</FormMessage>}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
        {multiple && picked.length > 0 && (
          <span className="mr-auto text-[0.78rem] text-muted-foreground">
            {picked.length} selected (10 at most)
          </span>
        )}
        <button type="button" className={SECONDARY} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className={PRIMARY}
          disabled={picked.length === 0}
        >
          Preview merge
        </button>
      </div>
    </form>
  );
}
