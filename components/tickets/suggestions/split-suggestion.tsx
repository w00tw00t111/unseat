"use client";

// "This email seems to contain 3 separate requests" (spec 8.2). The first
// request stays on this ticket; each other one is listed with a checkbox and
// an editable title. Approving opens one new ticket per ticked request,
// quoting the requester's own words; unticked ones are dismissed.

import { Loader2 } from "lucide-react";
import { useState, useTransition } from "react";
import { approveSplitAction, dismissSuggestionAction } from "@/app/(app)/tickets/[number]/suggestion-actions";
import { Input } from "@/components/shell/form-controls";
import type { SuggestionDto } from "@/lib/services/suggestions";
import { BannerFrame, PRIMARY_BUTTON, QUIET_BUTTON } from "./banner-frame";

type Split = Extract<SuggestionDto, { kind: "split" }>;

export function SplitSuggestion({ number, suggestion, more }: { number: number; suggestion: Split; more: number }) {
  const [rows, setRows] = useState(() => suggestion.items.map((item) => ({ ...item, checked: true })));
  const [notify, setNotify] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ticked = rows.filter((r) => r.checked);
  const total = rows.length + 1;

  const update = (actionId: string, patch: Partial<(typeof rows)[number]>) =>
    setRows((current) => current.map((r) => (r.actionId === actionId ? { ...r, ...patch } : r)));

  const run = (action: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const result = await action();
      setError(result.ok ? null : result.message);
    });

  const approve = () =>
    run(() =>
      approveSplitAction({
        number,
        selected: ticked.map((r) => ({ actionId: r.actionId, title: r.title })),
        dismissed: rows.filter((r) => !r.checked).map((r) => r.actionId),
        notifyRequester: notify,
      }),
    );

  return (
    <BannerFrame label="Several requests in one email" more={more} error={error}>
      <p>
        This email seems to contain {total} separate requests. The first stays here; tick the ones to open as their own
        tickets.
      </p>
      <ul className="mt-2.5 grid gap-2">
        {rows.map((row, i) => (
          <li key={row.actionId} className="grid gap-1.5 rounded-lg border bg-card px-3 py-2.5">
            <div className="flex items-center gap-2.5">
              <input
                type="checkbox"
                checked={row.checked}
                onChange={(e) => update(row.actionId, { checked: e.target.checked })}
                aria-label={`Open request ${i + 2} as a new ticket`}
                className="size-4 shrink-0 accent-[var(--primary)]"
              />
              <label htmlFor={`split-title-${row.actionId}`} className="sr-only">
                Subject of the new ticket for request {i + 2}
              </label>
              <Input
                id={`split-title-${row.actionId}`}
                value={row.title}
                maxLength={120}
                disabled={!row.checked}
                onChange={(e) => update(row.actionId, { title: e.target.value })}
                className="h-11 min-w-0 flex-1 text-[0.84rem] sm:h-8"
              />
            </div>
            {/* The requester's own words, as the new ticket will quote them. */}
            <blockquote className="line-clamp-3 border-l-2 border-link/30 pl-2.5 text-[0.8rem] whitespace-pre-line text-muted-foreground">
              {row.excerpt}
            </blockquote>
          </li>
        ))}
      </ul>
      <label className="mt-2.5 flex min-h-11 cursor-pointer items-center gap-2 text-[0.82rem] sm:min-h-0">
        <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="accent-[var(--primary)]" />
        Tell the requester about each new ticket
      </label>
      <div className="mt-2.5 flex flex-wrap gap-1">
        <button
          type="button"
          className={PRIMARY_BUTTON}
          disabled={pending || ticked.length === 0 || ticked.some((r) => !r.title.trim())}
          onClick={approve}
        >
          {pending && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
          {ticked.length === 1 ? "Open 1 new ticket" : `Open ${ticked.length} new tickets`}
        </button>
        <button type="button" className={QUIET_BUTTON} disabled={pending} onClick={() => run(() => dismissSuggestionAction(rows.map((r) => r.actionId)))}>
          Dismiss
        </button>
      </div>
    </BannerFrame>
  );
}
