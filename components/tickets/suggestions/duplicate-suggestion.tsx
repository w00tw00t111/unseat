"use client";

// "Looks like a duplicate of #96 'Outlook keeps asking for password' (Jane,
// 2 hours ago)" with Review merge, Link instead and Dismiss (spec 8.1). A
// "related" suggestion offers Link and Dismiss only: merging isn't proposed
// below the admin's threshold.

import Link from "next/link";
import { useState, useTransition } from "react";
import { dismissSuggestionAction, linkInsteadAction } from "@/app/(app)/tickets/[number]/suggestion-actions";
import type { SuggestionDto } from "@/lib/services/suggestions";
import { fullDate, timeAgo } from "../format";
import { BannerFrame, PRIMARY_BUTTON, QUIET_BUTTON } from "./banner-frame";
import { MergeReview } from "./merge-review";

type Duplicate = Extract<SuggestionDto, { kind: "merge" | "link" }>;

export function DuplicateSuggestion({ number, suggestion, more, timeZone }: { number: number; suggestion: Duplicate; more: number; timeZone: string }) {
  const [error, setError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [pending, start] = useTransition();
  const { other } = suggestion;
  const isMerge = suggestion.kind === "merge";

  const run = (action: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const result = await action();
      setError(result.ok ? null : result.message);
    });

  const otherLink = (
    <Link
      href={`/tickets/${other.number}`}
      className="font-medium text-link underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
    >
      #{other.number} &lsquo;{other.subject}&rsquo;
    </Link>
  );

  return (
    <BannerFrame
      label={isMerge ? "Possible duplicate" : "Possibly related ticket"}
      more={more}
      error={error}
      actions={
        !reviewing && (
          <>
            {isMerge && (
              <button type="button" className={PRIMARY_BUTTON} disabled={pending} onClick={() => setReviewing(true)}>
                Review merge
              </button>
            )}
            <button
              type="button"
              className={isMerge ? QUIET_BUTTON : PRIMARY_BUTTON}
              disabled={pending}
              onClick={() => run(() => linkInsteadAction(number, suggestion.actionId))}
            >
              {isMerge ? "Link instead" : "Link as related"}
            </button>
            <button type="button" className={QUIET_BUTTON} disabled={pending} onClick={() => run(() => dismissSuggestionAction([suggestion.actionId]))}>
              Dismiss
            </button>
          </>
        )
      }
    >
      <p>
        {isMerge ? "Looks like a duplicate of " : "May be related to "}
        {otherLink}{" "}
        <span className="text-muted-foreground">
          ({other.requesterName},{" "}
          {/* "2 hours ago" can tick over between the server render and hydration. */}
          <time dateTime={other.createdAt} title={fullDate(other.createdAt, timeZone)} suppressHydrationWarning>
            {timeAgo(other.createdAt)}
          </time>
          )
        </span>
      </p>
      {suggestion.reason && (
        <p className="mt-0.5 text-[0.8rem] text-muted-foreground">
          Reason: {suggestion.reason} <span className="tabular-nums">({Math.round(suggestion.confidence * 100)}% sure)</span>
        </p>
      )}
      {reviewing && suggestion.kind === "merge" && (
        <MergeReview
          actionId={suggestion.actionId}
          primaryNumber={suggestion.primaryNumber}
          secondaryNumbers={suggestion.secondaryNumbers}
          onClose={() => setReviewing(false)}
        />
      )}
    </BannerFrame>
  );
}
