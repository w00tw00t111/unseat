"use client";

// The small menu on each message card: "Split into new ticket" for this one
// message, or "Select messages to split" to tick several. In checkbox mode
// the menu becomes a checkbox. Nothing shows on a ticket that can't be split.

import { MoreHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useSplit } from "./split-context";

const FINE = "[@media(hover:hover)_and_(pointer:fine)]";

export function MessageSplitMenu({ messageId, who }: { messageId: string; who: string }) {
  const split = useSplit();
  if (!split) return null;
  const isFirst = split.firstMessageId === messageId;

  if (split.selecting) {
    return (
      <label
        className={cn("-my-2 inline-flex min-h-11 cursor-pointer items-center gap-1.5 px-1 text-[0.78rem] text-muted-foreground sm:min-h-8", isFirst && "cursor-not-allowed opacity-50")}
        title={isFirst ? "The first message stays: the ticket would lose where it started" : undefined}
      >
        <input
          type="checkbox"
          className="size-4 accent-[var(--primary)]"
          checked={split.selected.has(messageId)}
          disabled={isFirst}
          onChange={() => split.toggle(messageId)}
          aria-label={`Select the message from ${who}`}
        />
        Move
      </label>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`More for the message from ${who}`}
        className={cn(
          "press -my-2 grid size-11 place-items-center rounded-md text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:size-7",
          // Quiet until the card is hovered or the menu is open; always there on touch and for the keyboard.
          `transition-opacity duration-150 ${FINE}:opacity-0 ${FINE}:group-hover/message:opacity-100 ${FINE}:hover:bg-secondary ${FINE}:hover:text-foreground focus-visible:opacity-100 data-[popup-open]:opacity-100`,
        )}
      >
        <MoreHorizontal aria-hidden className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuItem
          disabled={isFirst}
          onClick={() => split.openSplit({ mode: "messages", messageIds: [messageId] })}
        >
          Split into new ticket
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => split.startSelecting(isFirst ? undefined : messageId)}>Select messages to split</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
