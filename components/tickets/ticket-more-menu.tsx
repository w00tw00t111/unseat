"use client";

// The ticket header's "More" menu: the less frequent things you do to a
// whole ticket (link it, merge it, split it, clone it). Each item opens its
// own dialog, kept in its own file; this menu only decides which one is open.
// To add an item: a name in `MoreDialog`, a DropdownMenuItem below, and the
// dialog next to the others at the bottom.

import {
  Copy,
  Ellipsis,
  GitMerge,
  GitPullRequestArrow,
  Link2,
  Scissors,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CloneDialog } from "./clone/clone-dialog";
import { LinkTicketDialog } from "./link-ticket-dialog";
import { MergeDialog } from "./merge/merge-dialog";
import { useSplit } from "./split/split-context";

type MoreDialog = "link" | "clone" | "merge-into" | "merge-others" | null;

export function TicketMoreMenu({
  number,
  canLink,
  canClone = false,
  canMerge = false,
}: {
  number: number;
  /** False on a merged ticket: its conversation lives on the primary now. */
  canLink: boolean;
  /** False on merged and runbook tickets (the service refuses them too). */
  canClone?: boolean;
  /** False on merged, closed and runbook tickets, or without the right to merge. */
  canMerge?: boolean;
}) {
  const [dialog, setDialog] = useState<MoreDialog>(null);
  // Null when this ticket can't be split (closed, merged, a runbook).
  const split = useSplit();
  const close = (open: boolean) => {
    if (!open) setDialog(null);
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-11 sm:size-9"
              aria-label={`More actions for ticket #${number}`}
            />
          }
        >
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuItem
              disabled={!canLink}
              onClick={() => setDialog("link")}
            >
              <Link2 aria-hidden />
              Link to a ticket
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!split}
              onClick={() => split?.startSelecting()}
            >
              <Scissors aria-hidden />
              Split into new ticket…
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canMerge}
              onClick={() => setDialog("merge-into")}
            >
              <GitMerge aria-hidden />
              Merge into another ticket…
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canMerge}
              onClick={() => setDialog("merge-others")}
            >
              <GitPullRequestArrow aria-hidden />
              Merge others into this…
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canClone}
              onClick={() => setDialog("clone")}
            >
              <Copy aria-hidden />
              Clone…
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <LinkTicketDialog
        number={number}
        open={dialog === "link"}
        onOpenChange={close}
      />
      <CloneDialog
        number={number}
        open={dialog === "clone"}
        onOpenChange={close}
      />
      <MergeDialog
        start={
          dialog === "merge-into"
            ? { mode: "into", number }
            : dialog === "merge-others"
              ? { mode: "others", number }
              : null
        }
        onOpenChange={close}
      />
    </>
  );
}
