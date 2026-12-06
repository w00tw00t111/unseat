"use client";

// The requester notices of a merge (spec 5.7). By default the secondary
// requesters are told, in their own email thread, where their request went;
// the primary's requester isn't. Texts are editable: {ticket}, {subject} and
// {primary} are filled in per email, and the preview shows the first one.

import { useId } from "react";
import type { MergePreviewDto } from "@/lib/services/ticket-merge";
import { CHECK_ROW, CHECKBOX, SECTION_LABEL } from "../split/dialog-styles";

export type NoticeState = {
  notifySecondary: boolean;
  secondaryText: string;
  notifyPrimary: boolean;
  primaryText: string;
  addRecipients: boolean;
};

const TEXTAREA =
  "w-full rounded-lg border bg-background px-3 py-2 text-[0.82rem] outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/** The same filling-in the service does, for the preview line. */
function fill(
  template: string,
  numbers: number[],
  subjects: string[],
  primary: number,
): string {
  const tags = numbers.map((n) => `#${n}`);
  const list =
    tags.length <= 1
      ? (tags[0] ?? "")
      : `${tags.slice(0, -1).join(", ")} and ${tags[tags.length - 1]}`;
  return template
    .replaceAll("{ticket}", list)
    .replaceAll("{subject}", subjects.join('", "'))
    .replaceAll("{primary}", `#${primary}`);
}

export function MergeNotices({
  preview,
  state,
  onChange,
}: {
  preview: MergePreviewDto;
  state: NoticeState;
  onChange: (next: NoticeState) => void;
}) {
  const ids = useId();
  const set = (patch: Partial<NoticeState>) => onChange({ ...state, ...patch });
  const people = preview.notices.secondary.recipients;
  const first = people[0];
  const subjects = first
    ? preview.secondaries
        .filter((s) => first.numbers.includes(s.number))
        .map((s) => s.subject)
    : [];

  return (
    <fieldset className="grid gap-2">
      <legend className={SECTION_LABEL}>Requesters</legend>

      {people.length === 0 ? (
        <p className="text-[0.8rem] text-muted-foreground">
          Every ticket has the same requester, so no notice is needed.
        </p>
      ) : (
        <>
          <label className={CHECK_ROW}>
            <input
              type="checkbox"
              checked={state.notifySecondary}
              onChange={(e) => set({ notifySecondary: e.target.checked })}
              className={CHECKBOX}
            />
            Tell {people.map((p) => p.name).join(", ")} their request is now on
            #{preview.primary.number}
          </label>
          {state.notifySecondary && (
            <div className="grid gap-1 pl-7">
              <label htmlFor={`${ids}-secondary`} className="sr-only">
                Notice to the other requesters
              </label>
              <textarea
                id={`${ids}-secondary`}
                rows={2}
                value={state.secondaryText}
                onChange={(e) => set({ secondaryText: e.target.value })}
                className={TEXTAREA}
              />
              {first && (
                <p className="text-[0.72rem] text-muted-foreground">
                  To {first.address}:{" "}
                  {fill(
                    state.secondaryText,
                    first.numbers,
                    subjects,
                    preview.primary.number,
                  )}
                </p>
              )}
            </div>
          )}

          <label className={CHECK_ROW}>
            <input
              type="checkbox"
              checked={state.notifyPrimary}
              onChange={(e) => set({ notifyPrimary: e.target.checked })}
              className={CHECKBOX}
            />
            Tell {preview.primary.requester.name} (requester of #
            {preview.primary.number}) too
          </label>
          {state.notifyPrimary && (
            <div className="pl-7">
              <label htmlFor={`${ids}-primary`} className="sr-only">
                Notice to the primary requester
              </label>
              <textarea
                id={`${ids}-primary`}
                rows={2}
                value={state.primaryText}
                onChange={(e) => set({ primaryText: e.target.value })}
                className={TEXTAREA}
              />
            </div>
          )}
        </>
      )}

      {preview.recipientsToAdd.length > 0 && (
        <label className={CHECK_ROW}>
          <input
            type="checkbox"
            checked={state.addRecipients}
            onChange={(e) => set({ addRecipients: e.target.checked })}
            className={CHECKBOX}
          />
          Add {preview.recipientsToAdd.join(", ")} to future replies on #
          {preview.primary.number}
        </label>
      )}
    </fieldset>
  );
}
