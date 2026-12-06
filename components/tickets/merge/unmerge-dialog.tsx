"use client";

// Unmerge: what goes back, what stays on the primary and why, and an
// optional apology to the requester (off by default: the merge notice can't
// be unsent, and a second email is the agent's call).

import { Dialog } from "@base-ui/react/dialog";
import { Loader2 } from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";
import {
  previewUnmergeAction,
  unmergeAction,
} from "@/app/(app)/tickets/[number]/merge-actions";
import { FormMessage } from "@/components/shell/form-controls";
import type { UnmergePreviewDto } from "@/lib/services/ticket-unmerge";
import { cn } from "@/lib/utils";
import { STATUS_LABEL } from "../chips";
import {
  BACKDROP,
  CHECK_ROW,
  CHECKBOX,
  POPUP,
  PRIMARY,
  SECONDARY,
  SECTION_LABEL,
} from "../split/dialog-styles";

export function UnmergeDialog({
  number,
  open,
  onOpenChange,
}: {
  number: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={BACKDROP} />
        <Dialog.Popup className={POPUP}>
          {open && (
            <UnmergeForm number={number} onClose={() => onOpenChange(false)} />
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function UnmergeForm({
  number,
  onClose,
}: {
  number: number;
  onClose: () => void;
}) {
  const ids = useId();
  const [preview, setPreview] = useState<UnmergePreviewDto | null>(null);
  const [notify, setNotify] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    startLoading(async () => {
      const result = await previewUnmergeAction(number);
      if (!result.ok) return setError(result.message);
      setPreview(result.data);
      setText(result.data.defaultNotice);
    });
  }, [number]);

  const confirm = () =>
    startSaving(async () => {
      const result = await unmergeAction({
        number,
        notifyRequester: notify,
        noticeText: notify ? text.trim() || undefined : undefined,
      });
      if (result.ok) onClose();
      else setError(result.message);
    });

  const lines: string[] = [];
  if (preview) {
    lines.push(
      `${preview.movesBack.messages} messages and ${preview.movesBack.attachments} files move back to #${preview.number}.`,
    );
    lines.push(
      `#${preview.number} reopens as ${STATUS_LABEL[preview.restoresStatus]}.`,
    );
    if (preview.fieldsReverted.length)
      lines.push(
        `On #${preview.primary.number}, these go back to what they were: ${preview.fieldsReverted.map((f) => f.label).join(", ")}.`,
      );
    if (preview.tagsRemoved.length)
      lines.push(
        `Tags taken off #${preview.primary.number}: ${preview.tagsRemoved.map((t) => `#${t}`).join(" ")}.`,
      );
    if (preview.recipientsRemoved.length)
      lines.push(
        `No longer on its replies: ${preview.recipientsRemoved.join(", ")}.`,
      );
    if (preview.collaboratorsRemoved.length)
      lines.push(
        `Taken off #${preview.primary.number}: ${preview.collaboratorsRemoved.join(", ")}.`,
      );
  }

  return (
    <div className="grid gap-3">
      <Dialog.Title className="text-lg font-medium">
        Unmerge #{number}
      </Dialog.Title>
      <Dialog.Description className="text-[0.82rem] text-muted-foreground">
        {preview
          ? `It comes back out of #${preview.primary.number} ${preview.primary.subject}, as it was before the merge.`
          : "Working out what goes back…"}
      </Dialog.Description>
      {loading && (
        <Loader2
          aria-label="Loading"
          className="size-4 animate-spin text-muted-foreground"
        />
      )}

      {preview && (
        <>
          <ul className="grid list-disc gap-1 pl-5 text-[0.82rem]">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>

          {(preview.keptOnPrimary.length > 0 ||
            preview.fieldsLeft.length > 0) && (
            <div className="grid gap-1.5">
              <h3 className={SECTION_LABEL}>
                Stays on #{preview.primary.number}
              </h3>
              <ul className="grid gap-1 text-[0.8rem] text-muted-foreground">
                {preview.keptOnPrimary.map((m) => (
                  <li key={m.id} className="truncate">
                    A later message from {m.from ?? preview.requester.name}:
                    &ldquo;{m.preview}&rdquo;
                  </li>
                ))}
                {preview.fieldsLeft.map((f) => (
                  <li key={f.field}>
                    {f.label}:{" "}
                    {f.reason.charAt(0).toLowerCase() + f.reason.slice(1)}
                  </li>
                ))}
              </ul>
              {preview.keptOnPrimary.length > 0 && (
                <p className="text-[0.72rem] text-muted-foreground">
                  Split them out of #{preview.primary.number} afterwards if they
                  belong here.
                </p>
              )}
            </div>
          )}

          <label className={CHECK_ROW}>
            <input
              type="checkbox"
              checked={notify}
              onChange={(e) => setNotify(e.target.checked)}
              className={CHECKBOX}
            />
            Email {preview.requester.name} that it&apos;s back on its own ticket
          </label>
          {notify && (
            <div className="pl-7">
              <label htmlFor={`${ids}-text`} className="sr-only">
                Message to the requester
              </label>
              <textarea
                id={`${ids}-text`}
                rows={2}
                value={text}
                onChange={(e) => setText(e.target.value)}
                className="w-full rounded-lg border bg-background px-3 py-2 text-[0.82rem] outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            </div>
          )}
        </>
      )}

      {error && <FormMessage tone="error">{error}</FormMessage>}

      <div
        className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")}
      >
        <button type="button" className={SECONDARY} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={PRIMARY}
          disabled={!preview || saving}
          onClick={confirm}
        >
          {saving && <Loader2 aria-hidden className="size-4 animate-spin" />}
          Unmerge #{number}
        </button>
      </div>
    </div>
  );
}
