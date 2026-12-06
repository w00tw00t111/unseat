"use client";

// Multi-select on the inbox, for the bulk "Merge" action (spec 5.9): a
// checkbox on each row that can be merged, and a bar that appears once
// two are ticked. Merge opens the usual preview with the oldest selected
// ticket as primary. Selection lives in this provider, so the list itself
// stays a server-rendered list of links.

import { GitMerge } from "lucide-react";
import { createContext, useContext, useState } from "react";
import { cn } from "@/lib/utils";
import { CHECKBOX, PRIMARY, SECONDARY } from "../split/dialog-styles";
import { MergeDialog, type MergeStart } from "./merge-dialog";

/** One primary and up to 10 secondaries. */
const MAX_SELECTED = 11;

type Picked = { number: number; createdAt: string };
type Selection = { picked: Picked[]; toggle: (ticket: Picked) => void };

const SelectionContext = createContext<Selection | null>(null);

export function MergeSelectionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [picked, setPicked] = useState<Picked[]>([]);
  const [start, setStart] = useState<MergeStart | null>(null);
  const toggle = (ticket: Picked) =>
    setPicked((list) =>
      list.some((p) => p.number === ticket.number)
        ? list.filter((p) => p.number !== ticket.number)
        : list.length >= MAX_SELECTED
          ? list
          : [...list, ticket],
    );

  const open = () => {
    const oldest = [...picked].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number,
    )[0];
    setStart({
      mode: "bulk",
      primaryNumber: oldest.number,
      numbers: picked.map((p) => p.number),
    });
  };

  return (
    <SelectionContext.Provider value={{ picked, toggle }}>
      {picked.length > 0 && (
        <div
          role="region"
          aria-label="Selected tickets"
          className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-[0.82rem]"
        >
          <span className="font-medium">{picked.length} selected</span>
          <span className="text-muted-foreground">
            {picked.length < 2
              ? "Select one more to merge."
              : "The oldest becomes the primary; you can change it."}
          </span>
          <span className="ml-auto flex gap-2">
            <button
              type="button"
              className={SECONDARY}
              onClick={() => setPicked([])}
            >
              Clear
            </button>
            <button
              type="button"
              className={PRIMARY}
              disabled={picked.length < 2}
              onClick={open}
            >
              <GitMerge aria-hidden className="size-4" />
              Merge {picked.length} tickets
            </button>
          </span>
        </div>
      )}
      {children}
      <MergeDialog
        start={start}
        onOpenChange={(next) => {
          if (next) return;
          setStart(null);
          setPicked([]);
        }}
      />
    </SelectionContext.Provider>
  );
}

/** The row checkbox. Renders nothing outside the provider, or for a ticket that can't be merged. */
export function MergeCheckbox({
  number,
  subject,
  createdAt,
  mergeable,
}: {
  number: number;
  subject: string;
  createdAt: string;
  mergeable: boolean;
}) {
  const selection = useContext(SelectionContext);
  if (!selection) return null;
  const checked = selection.picked.some((p) => p.number === number);
  const full = !checked && selection.picked.length >= MAX_SELECTED;
  return (
    <label
      className={cn(
        "grid size-11 shrink-0 place-items-center sm:size-10",
        mergeable ? "cursor-pointer" : "invisible",
      )}
    >
      <span className="sr-only">
        Select #{number} {subject} to merge
      </span>
      <input
        type="checkbox"
        checked={checked}
        disabled={!mergeable || full}
        onChange={() => selection.toggle({ number, createdAt })}
        className={CHECKBOX}
      />
    </label>
  );
}
