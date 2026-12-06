"use client";

// Shows a freshly generated password exactly once. It lives only in this
// component's state: nothing stores it, so closing the panel or reloading
// the page loses it for good (rotate to get a new one).

import { KeyRound } from "lucide-react";
import { useId } from "react";
import { CopyButton } from "@/components/copy-button";
import type { NewCredentials } from "@/lib/services/reporting-access";
import { fullDate } from "@/components/tickets/format";
import { SECONDARY_BUTTON } from "./styles";

export function PasswordReveal({
  credentials,
  rotated,
  timezone,
  onDone,
}: {
  credentials: NewCredentials;
  rotated: boolean;
  timezone: string;
  onDone: () => void;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="enter mb-6 rounded-xl border border-warning/30 bg-warning-soft p-3 text-warning sm:p-4"
    >
      <div className="flex items-start gap-2.5">
        <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <h3 id={`${id}-title`} className="text-[0.92rem] font-medium">
            {rotated ? "New password" : "Password for the reporting login"}
          </h3>
          <p className="mt-0.5 text-[0.82rem] leading-snug">
            This is the only time you&apos;ll see it. Copy it into Power BI or a password manager now.
            {credentials.expiresAt && ` It stops working on ${fullDate(credentials.expiresAt, timezone)}.`}
          </p>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2">
        <label htmlFor={`${id}-password`} className="sr-only">
          Password
        </label>
        <input
          id={`${id}-password`}
          readOnly
          value={credentials.password}
          onFocus={(e) => e.currentTarget.select()}
          spellCheck={false}
          autoComplete="off"
          className="h-11 min-w-0 flex-1 rounded-lg border bg-card px-2.5 font-mono text-[0.82rem] text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8"
        />
        <CopyButton value={credentials.password} label="Copy password" />
      </div>
      {rotated && (
        <p className="mt-3 text-[0.8rem] leading-snug">
          Power BI keeps failing to refresh until you give it the new password. In Desktop: File, Options and settings, Data
          source settings, Edit permissions. In the Power BI service: the semantic model&apos;s Settings, Data source
          credentials, Edit credentials.
        </p>
      )}
      <div className="mt-3 flex justify-end">
        <button type="button" onClick={onDone} className={SECONDARY_BUTTON}>
          I&apos;ve saved it
        </button>
      </div>
    </section>
  );
}
