"use client";

// Split state for one ticket page: whether the agent is picking messages
// (checkbox mode), which ones, and which split the dialog is open for.
// Every message's hover menu, the text-selection button and the More menu
// talk to this one provider, so they all open the same dialog.

import Link from "next/link";
import { X } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { PRIMARY, SECONDARY } from "./dialog-styles";
import { SelectionSplitButton } from "./selection-split-button";
import { SplitDialog, type SplitTarget } from "./split-dialog";

type SplitState = {
  number: number;
  /** The ticket's first message never moves (the service refuses it too). */
  firstMessageId: string | null;
  selecting: boolean;
  selected: ReadonlySet<string>;
  toggle: (messageId: string) => void;
  /** Checkbox mode, optionally with one message already ticked. */
  startSelecting: (messageId?: string) => void;
  openSplit: (target: SplitTarget) => void;
};

const SplitContext = createContext<SplitState | null>(null);

/** The split state, or null when this ticket can't be split (closed, merged, a runbook). */
export function useSplit(): SplitState | null {
  return useContext(SplitContext);
}

export function SplitProvider({
  number,
  firstMessageId,
  enabled,
  children,
}: {
  number: number;
  firstMessageId: string | null;
  enabled: boolean;
  children: React.ReactNode;
}) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [target, setTarget] = useState<SplitTarget | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [done, setDone] = useState<{ newNumber: number; message: string } | null>(null);

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const startSelecting = useCallback((id?: string) => {
    setSelecting(true);
    setSelected(new Set(id ? [id] : []));
  }, []);
  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);
  const openSplit = useCallback((next: SplitTarget) => {
    setDone(null);
    setTarget(next);
    setDialogOpen(true);
  }, []);

  const value = useMemo<SplitState>(
    () => ({ number, firstMessageId, selecting, selected, toggle, startSelecting, openSplit }),
    [number, firstMessageId, selecting, selected, toggle, startSelecting, openSplit],
  );

  if (!enabled) return <>{children}</>;

  return (
    <SplitContext.Provider value={value}>
      {children}
      <SelectionSplitButton onSplit={openSplit} />
      {selecting && (
        <div
          role="toolbar"
          aria-label="Split messages"
          className="fixed inset-x-3 bottom-3 z-40 mx-auto flex max-w-xl flex-wrap items-center gap-2 rounded-xl border bg-popover p-2 pl-4 text-[0.85rem] shadow-lg duration-150 animate-in fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none sm:flex-nowrap"
        >
          <span className="min-w-0 flex-1 tabular-nums" aria-live="polite">
            {selected.size === 0 ? "Tick the messages to move" : selected.size === 1 ? "1 message selected" : `${selected.size} messages selected`}
          </span>
          <button type="button" className={SECONDARY} onClick={stopSelecting}>
            Cancel
          </button>
          <button
            type="button"
            className={PRIMARY}
            disabled={selected.size === 0}
            onClick={() => openSplit({ mode: "messages", messageIds: [...selected] })}
          >
            Split into new ticket
          </button>
        </div>
      )}
      {done && (
        <p
          role="status"
          className={cn(
            "fixed inset-x-3 bottom-3 z-40 mx-auto flex max-w-xl items-center gap-3 rounded-xl border bg-popover p-2 pl-4 text-[0.85rem] shadow-lg duration-150 animate-in fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none",
            selecting && "hidden",
          )}
        >
          <span className="min-w-0 flex-1">{done.message}</span>
          <Link href={`/tickets/${done.newNumber}`} className={PRIMARY}>
            Open #{done.newNumber}
          </Link>
          <button type="button" aria-label="Dismiss" className={cn(SECONDARY, "w-11 px-0 sm:w-9")} onClick={() => setDone(null)}>
            <X aria-hidden className="size-4" />
          </button>
        </p>
      )}
      <SplitDialog
        number={number}
        target={target}
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onDone={(result) => {
          setDialogOpen(false);
          stopSelecting();
          setDone(result);
        }}
      />
    </SplitContext.Provider>
  );
}
