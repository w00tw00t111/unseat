"use client";

// The header's main action: resolve the ticket, or reopen it once resolved.

import { Check, RotateCcw } from "lucide-react";
import { useState, useTransition } from "react";
import { updateTicketAction } from "@/app/(app)/tickets/[number]/actions";

export function ResolveButton({ number, resolved }: { number: number; resolved: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState("");

  const click = () =>
    start(async () => {
      const result = resolved
        ? await updateTicketAction(number, { status: "open" }, "Ticket reopened")
        : await updateTicketAction(number, { status: "resolved" }, "Ticket resolved");
      setError(result.ok ? "" : result.message);
    });

  return (
    <div className="flex flex-col items-stretch gap-1 sm:items-end">
      <button
        type="button"
        onClick={click}
        disabled={pending}
        className={
          resolved
            ? "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border bg-card px-3.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
            : "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85"
        }
      >
        {resolved ? <RotateCcw aria-hidden className="size-4" /> : <Check aria-hidden className="size-4" />}
        {resolved ? "Reopen ticket" : "Resolve ticket"}
      </button>
      <p role="status" aria-live="polite" className="max-w-xs text-[0.75rem] text-destructive empty:hidden">
        {error}
      </p>
    </div>
  );
}
