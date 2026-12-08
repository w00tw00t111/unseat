"use client";

// Keyboard shortcuts on the ticket page (prod Section 17):
//   r  reply        n  internal note
//   a  assign       e  resolve
//   c  canned responses (the picker; Ctrl/Cmd+/ does the same in the reply box)
// They're ignored while typing in a field or with Ctrl/Cmd/Alt held, and
// nothing animates: shortcuts are used many times a day, and motion would
// only make them feel slow.

import { Keyboard } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { updateTicketAction } from "@/app/(app)/tickets/[number]/actions";
import { CANNED_EVENT, COMPOSE_EVENT } from "./reply-box";

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

const KEYS = [
  ["R", "Reply"],
  ["N", "Internal note"],
  ["A", "Assign"],
  ["E", "Resolve"],
  ["C", "Canned responses"],
] as const;

export function TicketShortcuts({
  number,
  resolved,
  notesOnly = false,
  canResolve = true,
}: {
  number: number;
  resolved: boolean;
  /** Runbook tasks take notes only: no Reply key. */
  notesOnly?: boolean;
  /** False on a running runbook, which resolves itself: no Resolve key. */
  canResolve?: boolean;
}) {
  const [, start] = useTransition();
  const [message, setMessage] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      const key = event.key.toLowerCase();
      if ((key === "r" && !notesOnly) || key === "n") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent(COMPOSE_EVENT, { detail: { mode: key === "r" ? "reply" : "note" } }));
      } else if (key === "c") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent(CANNED_EVENT));
      } else if (key === "a") {
        event.preventDefault();
        document.getElementById("ticket-assignee")?.focus();
      } else if (key === "e" && !resolved && canResolve) {
        event.preventDefault();
        start(async () => {
          const result = await updateTicketAction(number, { status: "resolved" }, "Ticket resolved");
          setMessage(result.message);
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [number, resolved, notesOnly, canResolve]);
  const keys = KEYS.filter(([key]) => !(key === "R" && notesOnly) && !(key === "E" && !canResolve));

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.75rem] text-muted-foreground">
      <span className="sr-only" role="status" aria-live="polite">
        {message}
      </span>
      <span className="inline-flex items-center gap-1">
        <Keyboard aria-hidden className="size-3.5" />
        Shortcuts
      </span>
      {keys.map(([key, label]) => (
        <span key={key} className="inline-flex items-center gap-1">
          <kbd className="inline-grid h-5 min-w-5 place-items-center rounded border bg-card px-1 font-mono text-[0.68rem] text-foreground">{key}</kbd>
          {label}
        </span>
      ))}
    </div>
  );
}
