"use client";

// The merge dialog. Three ways in:
// - "Merge into another ticket" (More menu): pick the one ticket this merges into;
// - "Merge others into this" (More menu): pick up to 10 tickets to bring in;
// - "Merge" on the inbox with tickets selected: straight to the preview,
//   the oldest selected ticket as primary.
// Then the preview (merge-preview.tsx): the primary, the field table, the
// notices, and a confirm button that names the result.
//
// Motion: the dialog uses the app's standard dialog fade and zoom. Moving
// from picking to the preview swaps the body with the app's one entrance
// (8px rise and fade, shortened to 180ms) so the change of step reads as a
// step, not a jump; under reduced motion it only fades.

import { Dialog } from "@base-ui/react/dialog";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { BACKDROP, POPUP } from "../split/dialog-styles";
import { MergePicker } from "./merge-picker";
import { MergePreview } from "./merge-preview";

export type MergeStart =
  /** This ticket merges into one the agent picks. */
  | { mode: "into"; number: number }
  /** The agent picks tickets to merge into this one. */
  | { mode: "others"; number: number }
  /** Tickets selected in the inbox; the oldest is the default primary. */
  | {
      mode: "bulk";
      primaryNumber: number;
      numbers: number[];
      /** An AI merge suggestion this carries out: the merge marks it executed in the same transaction. */
      actionId?: string;
      /** Called after a successful merge, before the dialog closes and navigates. */
      onMerged?: (result: { primaryNumber: number; actionId?: string }) => void;
    };

export function MergeDialog({
  start,
  onOpenChange,
}: {
  start: MergeStart | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={start !== null} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={BACKDROP} />
        <Dialog.Popup className={cn(POPUP, "sm:max-w-2xl")}>
          {/* Mounted fresh each time it opens, so it starts from the defaults. */}
          {start && (
            <MergeFlow start={start} onClose={() => onOpenChange(false)} />
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type Chosen = { primaryNumber: number; numbers: number[] };

function MergeFlow({
  start,
  onClose,
}: {
  start: MergeStart;
  onClose: () => void;
}) {
  const router = useRouter();
  const [chosen, setChosen] = useState<Chosen | null>(
    start.mode === "bulk"
      ? { primaryNumber: start.primaryNumber, numbers: start.numbers }
      : null,
  );

  if (!chosen && start.mode !== "bulk") {
    return (
      <div
        key="pick"
        className="enter grid gap-3"
        style={{ animationDuration: "180ms" }}
      >
        <Dialog.Title className="text-lg font-medium">
          {start.mode === "into"
            ? `Merge #${start.number} into another ticket`
            : `Merge tickets into #${start.number}`}
        </Dialog.Title>
        <Dialog.Description className="text-[0.82rem] text-muted-foreground">
          {start.mode === "into"
            ? "Its messages, files and people move to the ticket you pick, and it closes with a pointer there. You can unmerge it later."
            : "Their messages, files and people move into this ticket, and they close with a pointer here. You can unmerge each one later."}
        </Dialog.Description>
        <MergePicker
          number={start.number}
          multiple={start.mode === "others"}
          onCancel={onClose}
          onPick={(numbers) =>
            setChosen(
              start.mode === "into"
                ? {
                    primaryNumber: numbers[0],
                    numbers: [numbers[0], start.number],
                  }
                : {
                    primaryNumber: start.number,
                    numbers: [start.number, ...numbers],
                  },
            )
          }
        />
      </div>
    );
  }

  return (
    <div
      key="preview"
      className="enter grid gap-3"
      style={{ animationDuration: "180ms" }}
    >
      <MergePreview
        numbers={chosen!.numbers}
        initialPrimary={chosen!.primaryNumber}
        onBack={start.mode === "bulk" ? undefined : () => setChosen(null)}
        onCancel={onClose}
        actionId={start.mode === "bulk" ? start.actionId : undefined}
        onMerged={(primaryNumber) => {
          if (start.mode === "bulk")
            start.onMerged?.({ primaryNumber, actionId: start.actionId });
          onClose();
          router.push(`/tickets/${primaryNumber}`);
        }}
      />
    </div>
  );
}
