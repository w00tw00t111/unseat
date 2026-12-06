"use client";

// The merge preview: which ticket is the primary, what moves, the fields
// that differ, warnings, the requester notices and the internal note. The
// confirm button names the result ("Merge 3 tickets into #100"). Nothing
// changes until it's pressed; the service checks everything again then.

import { AlertTriangle, ArrowLeft, Ban, Loader2 } from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";
import {
  mergeAction,
  previewMergeAction,
} from "@/app/(app)/tickets/[number]/merge-actions";
import { FormMessage } from "@/components/shell/form-controls";
import type { MergePreviewDto } from "@/lib/services/ticket-merge";
import { cn } from "@/lib/utils";
import {
  CHECK_ROW,
  CHECKBOX,
  PRIMARY,
  SECONDARY,
  SECTION_LABEL,
} from "../split/dialog-styles";
import { MergeFieldTable } from "./merge-field-table";
import { MergeNotices, type NoticeState } from "./merge-notices";

export function MergePreview({
  numbers,
  initialPrimary,
  actionId,
  onBack,
  onCancel,
  onMerged,
}: {
  /** Every ticket in the merge, the primary included. */
  numbers: number[];
  initialPrimary: number;
  /** The AI suggestion this merge carries out, if any. */
  actionId?: string;
  onBack?: () => void;
  onCancel: () => void;
  onMerged: (primaryNumber: number) => void;
}) {
  const ids = useId();
  const [primary, setPrimary] = useState(initialPrimary);
  const [preview, setPreview] = useState<MergePreviewDto | null>(null);
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [notices, setNotices] = useState<NoticeState | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  const [merging, startMerging] = useTransition();

  // A new primary means new defaults: reload the preview and start the choices over.
  useEffect(() => {
    startLoading(async () => {
      const result = await previewMergeAction(
        primary,
        numbers.filter((n) => n !== primary),
      );
      if (!result.ok) return setError(result.message);
      const p = result.data;
      setError(null);
      setPreview(p);
      setChoices({});
      setNote(p.defaultNote);
      setNotices({
        notifySecondary: true,
        secondaryText: p.notices.secondary.template,
        notifyPrimary: false,
        primaryText: p.notices.primary.template,
        addRecipients: true,
      });
    });
  }, [primary, numbers]);

  const all = preview ? [preview.primary, ...preview.secondaries] : [];
  const count = all.length;
  const blocked = !preview || preview.blockers.length > 0;

  const confirm = () =>
    preview &&
    notices &&
    startMerging(async () => {
      const result = await mergeAction({
        primaryNumber: preview.primary.number,
        secondaryNumbers: preview.secondaries.map((s) => s.number),
        fieldChoices: choices,
        note,
        notifySecondary: notices.notifySecondary,
        notifyPrimary: notices.notifyPrimary,
        addRecipients: notices.addRecipients,
        actionId,
        noticeText: {
          secondary: notices.secondaryText.trim() || undefined,
          primary: notices.primaryText.trim() || undefined,
        },
      });
      if (result.ok) onMerged(result.data.primaryNumber);
      else setError(result.message);
    });

  return (
    <div className="grid gap-4">
      <div className="flex items-start gap-2">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className={cn(SECONDARY, "size-11 px-0 sm:size-9")}
            aria-label="Back to choosing tickets"
          >
            <ArrowLeft aria-hidden className="size-4" />
          </button>
        )}
        <div className="min-w-0">
          <h2 className="text-lg font-medium">Review the merge</h2>
          <p className="text-[0.82rem] text-muted-foreground">
            {preview
              ? `${preview.totals.messages} messages and ${preview.totals.attachments} files move to #${preview.primary.number}. The others close with a pointer to it, and you can unmerge each one later.`
              : "Working out what moves…"}
          </p>
        </div>
        {loading && (
          <Loader2
            aria-label="Loading"
            className="ml-auto size-4 shrink-0 animate-spin text-muted-foreground"
          />
        )}
      </div>

      {preview && (
        <>
          <fieldset className="grid gap-1.5">
            <legend className={cn(SECTION_LABEL, "mb-1")}>
              Merge into (primary)
            </legend>
            {all.map((t) => (
              <label
                key={t.number}
                className={cn(
                  CHECK_ROW,
                  "rounded-lg border px-3",
                  primary === t.number && "border-ring bg-secondary/60",
                )}
              >
                <input
                  type="radio"
                  name={`${ids}-primary`}
                  checked={primary === t.number}
                  onChange={() => setPrimary(t.number)}
                  className={CHECKBOX}
                />
                <span className="w-14 shrink-0 font-mono text-[0.75rem] text-muted-foreground">
                  #{t.number}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">
                  {t.subject}
                </span>
                <span className="hidden shrink-0 text-[0.75rem] text-muted-foreground sm:inline">
                  {t.requester.name} · {t.messageCount} messages
                </span>
              </label>
            ))}
            <p className="text-[0.75rem] text-muted-foreground">
              The oldest ticket is suggested: it has the earliest SLA clock. The
              primary&apos;s requester stays.
            </p>
          </fieldset>

          {(preview.blockers.length > 0 || preview.warnings.length > 0) && (
            <ul className="grid gap-1 text-[0.8rem]">
              {preview.blockers.map((b) => (
                <li
                  key={b}
                  className="flex items-start gap-1.5 text-destructive"
                >
                  <Ban aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  {b}
                </li>
              ))}
              {preview.warnings.map((w) => (
                <li key={w} className="flex items-start gap-1.5">
                  <AlertTriangle
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0 text-warning"
                  />
                  {w}
                </li>
              ))}
            </ul>
          )}

          <section className="grid gap-1.5" aria-labelledby={`${ids}-fields`}>
            <h3 id={`${ids}-fields`} className={SECTION_LABEL}>
              Fields
            </h3>
            <MergeFieldTable
              rows={preview.rows}
              numbers={all.map((t) => t.number)}
              choices={choices}
              onChoose={(field, n) =>
                setChoices(({ [field]: _old, ...rest }) => {
                  void _old;
                  return n === null ? rest : { ...rest, [field]: n };
                })
              }
            />
            {preview.tags.added.length > 0 && (
              <p className="text-[0.75rem] text-muted-foreground">
                Tags added: {preview.tags.added.map((t) => `#${t}`).join(" ")}
              </p>
            )}
          </section>

          {notices && (
            <MergeNotices
              preview={preview}
              state={notices}
              onChange={setNotices}
            />
          )}

          <div className="grid gap-1.5">
            <label htmlFor={`${ids}-note`} className={SECTION_LABEL}>
              Internal note on #{preview.primary.number}
            </label>
            <textarea
              id={`${ids}-note`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              className="w-full rounded-lg border bg-background px-3 py-2 text-[0.85rem] outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            />
            <p className="text-[0.72rem] text-muted-foreground">
              Leave it empty for no note.
            </p>
          </div>
        </>
      )}

      {error && <FormMessage tone="error">{error}</FormMessage>}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className={SECONDARY} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className={PRIMARY}
          disabled={blocked || loading || merging}
          onClick={confirm}
        >
          {merging && <Loader2 aria-hidden className="size-4 animate-spin" />}
          {preview
            ? `Merge ${count} tickets into #${preview.primary.number}`
            : "Merge"}
        </button>
      </div>
    </div>
  );
}
