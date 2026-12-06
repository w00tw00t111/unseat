"use client";

// "Split selection into new ticket": appears above text the agent selects
// inside one message body (marked data-split-message="<id>"). The text is
// sent as typed on screen; the server checks it is really in the message.

import { Scissors } from "lucide-react";
import { useEffect, useState } from "react";
import type { SplitTarget } from "./split-dialog";

type Found = { messageId: string; text: string; top: number; left: number };

/** Shorter than this is a stray click, not something worth a ticket. */
const MIN_CHARS = 3;

function currentSelection(): Found | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const text = selection.toString().trim();
  if (text.length < MIN_CHARS) return null;
  const holder = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-split-message]");
  const start = holder(selection.anchorNode);
  // Both ends inside the same message: an excerpt quotes one email.
  if (!start || start !== holder(selection.focusNode)) return null;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  return { messageId: start.dataset.splitMessage!, text, top: rect.top, left: rect.left + rect.width / 2 };
}

export function SelectionSplitButton({ onSplit }: { onSplit: (target: SplitTarget) => void }) {
  const [found, setFound] = useState<Found | null>(null);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setFound(currentSelection()));
    };
    document.addEventListener("selectionchange", update);
    // The button is fixed to the screen, so it follows the text on scroll.
    window.addEventListener("scroll", update, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("scroll", update);
    };
  }, []);

  if (!found) return null;
  // Above the selection, or below its top edge when there's no room.
  const top = found.top > 56 ? found.top - 48 : found.top + 8;
  return (
    <button
      type="button"
      // Keep the selection: a normal mousedown would clear it before the click.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        onSplit({ mode: "excerpt", messageId: found.messageId, text: found.text });
        window.getSelection()?.removeAllRanges();
      }}
      style={{ top, left: found.left }}
      className="press fixed z-40 inline-flex h-10 -translate-x-1/2 items-center gap-1.5 rounded-lg bg-primary px-3 text-[0.82rem] font-medium text-primary-foreground shadow-lg outline-none duration-150 animate-in fade-in-0 zoom-in-95 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:animate-none sm:h-8"
    >
      <Scissors aria-hidden className="size-3.5" />
      Split selection into new ticket
    </button>
  );
}
