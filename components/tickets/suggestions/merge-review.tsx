"use client";

// "Review merge" for an AI duplicate suggestion: opens the normal merge
// preview, pre-filled with the suggested primary and tickets (spec 8.1). The
// agent can still change the primary, the fields and the notices. The dialog
// merges as the signed-in agent with the suggestion's actionId, so the merge
// marks the suggestion executed in the same transaction; afterwards we add
// the "approved" line to the timeline.

import { recordMergeApprovedAction } from "@/app/(app)/tickets/[number]/suggestion-actions";
import { MergeDialog } from "@/components/tickets/merge/merge-dialog";

export function MergeReview({
  actionId,
  primaryNumber,
  secondaryNumbers,
  onClose,
}: {
  actionId: string;
  primaryNumber: number;
  secondaryNumbers: number[];
  onClose: () => void;
}) {
  return (
    <MergeDialog
      start={{
        mode: "bulk",
        primaryNumber,
        numbers: [primaryNumber, ...secondaryNumbers.filter((n) => n !== primaryNumber)],
        actionId,
        // The dialog moves on to the primary right after; the event write doesn't need to block it.
        onMerged: () => void recordMergeApprovedAction(actionId),
      }}
      onOpenChange={(open) => !open && onClose()}
    />
  );
}
