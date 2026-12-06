"use client";

// The banner on a merged ticket: "Merged into #100 on 6 Dec by Sam", a link
// to where the conversation is now, and Unmerge for anyone who can see both
// tickets. The page above it is read-only (no composer, fields locked).

import { GitMerge } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { MergeStatusDto } from "@/lib/services/ticket-merge-read";
import { fullDate } from "../format";
import { SECONDARY } from "../split/dialog-styles";
import { UnmergeDialog } from "./unmerge-dialog";

export function MergedBanner({
  number,
  status,
  timeZone,
}: {
  number: number;
  status: MergeStatusDto;
  timeZone: string;
}) {
  const [unmerging, setUnmerging] = useState(false);
  if (!status.merged) return null;
  const when = status.mergedAt
    ? ` on ${fullDate(status.mergedAt, timeZone)}`
    : "";
  const who = status.mergedBy ? ` by ${status.mergedBy}` : "";

  return (
    <div
      role="note"
      className="mt-4 flex flex-col gap-2 rounded-lg border bg-secondary/50 px-3 py-2.5 text-[0.85rem] sm:flex-row sm:items-center"
    >
      <GitMerge
        aria-hidden
        className="hidden size-4 shrink-0 text-muted-foreground sm:block"
      />
      <p className="min-w-0 flex-1">
        {status.mergedInto ? (
          <>
            Merged into{" "}
            <Link
              href={`/tickets/${status.mergedInto.number}`}
              className="font-medium text-link underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
            >
              #{status.mergedInto.number} {status.mergedInto.subject}
            </Link>
          </>
        ) : (
          "Merged into a ticket you can't see"
        )}
        {when}
        {who}. Its conversation continues there; this ticket is read-only.
      </p>
      {status.canUnmerge && (
        <>
          <button
            type="button"
            className={SECONDARY}
            onClick={() => setUnmerging(true)}
          >
            Unmerge
          </button>
          <UnmergeDialog
            number={number}
            open={unmerging}
            onOpenChange={setUnmerging}
          />
        </>
      )}
    </div>
  );
}
