"use client";

// The AI summary at the top of a ticket. Shows the stored summary (written
// by the AI pipeline), and a "Summarize thread" button that asks for a fresh
// one on demand. The fresh summary is only shown here; nothing is saved.
// The button is hidden when no AI provider is connected.

import { RefreshCw } from "lucide-react";
import { useState, useTransition } from "react";
import { summarizeThreadAction } from "@/app/(app)/tickets/[number]/actions";
import { cn } from "@/lib/utils";
import { AiBadge } from "./chips";

export function ThreadSummary({ number, stored, aiConnected }: { number: number; stored: string | null; aiConnected: boolean }) {
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  const summary = fresh ?? stored;
  if (!summary && !aiConnected) return null;

  const summarize = () =>
    start(async () => {
      const result = await summarizeThreadAction(number);
      if (result.ok) {
        setFresh(result.text);
        setError("");
      } else setError(result.message);
    });

  return (
    <section aria-label="AI summary" className="mt-4 rounded-xl border border-link/20 bg-link/5 px-4 py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <AiBadge className="mt-0.5" label="Summary" />
          <p className={cn("text-[0.88rem] leading-relaxed", !summary && "text-muted-foreground")} aria-live="polite">
            {pending ? "Summarizing the thread…" : (summary ?? "No summary yet.")}
          </p>
        </div>
        {aiConnected && (
          <button
            type="button"
            onClick={summarize}
            disabled={pending}
            className="press inline-flex h-11 shrink-0 items-center gap-1.5 self-start rounded-lg px-2.5 text-[0.8rem] font-medium text-link outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-link/10"
          >
            <RefreshCw aria-hidden className={cn("size-3.5", pending && "animate-spin")} />
            Summarize thread
          </button>
        )}
      </div>
      {error && (
        <p role="status" className="mt-2 text-[0.8rem] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
