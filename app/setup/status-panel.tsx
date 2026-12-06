// The "Connected services" list shown on /setup, /setup/next and
// /settings/status: each integration, whether it's ready, and how to fix it.

import { randomBytes } from "node:crypto";
import { CircleAlert, CircleCheck, CircleX } from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import type { SystemStatus } from "@/lib/services/system";
import { cn } from "@/lib/utils";
import { toStatusChecks, type CheckState } from "./status-checks";

export function StatusPanel({ status, className }: { status: SystemStatus; className?: string }) {
  const checks = toStatusChecks(status);
  const readyCount = checks.filter((c) => c.state === "ready").length;
  // A fresh random value the admin can paste as CRON_SECRET. Generated per
  // request and never stored, so showing it reveals nothing.
  const suggestedCronSecret = status.cronSecret ? null : randomBytes(24).toString("base64url");

  return (
    <section aria-labelledby="status-heading" className={cn("rounded-xl border bg-card", className)}>
      <div className="flex items-center justify-between gap-4 border-b px-4 py-3 sm:px-5">
        <h2 id="status-heading" className="text-sm">
          Connected services
        </h2>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {readyCount} of {checks.length} ready
        </span>
      </div>

      <ul className="divide-y">
        {checks.map((check, i) => (
          <li
            key={check.id}
            className="enter-row flex gap-3 px-4 py-3.5 sm:px-5"
            style={{ "--i": i } as React.CSSProperties}
          >
            <StateIcon state={check.state} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-sm font-medium">{check.name}</span>
                <code className="font-mono text-[0.72rem] text-muted-foreground">{check.detail}</code>
              </div>
              <p className="mt-0.5 text-[0.82rem] leading-snug text-muted-foreground">{check.hint}</p>

              {check.id === "cron" && suggestedCronSecret && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <code className="min-w-0 max-w-full truncate rounded-md border bg-background px-2 py-1.5 font-mono text-[0.72rem]">
                    {suggestedCronSecret}
                  </code>
                  <CopyButton value={suggestedCronSecret} label="Copy value" />
                </div>
              )}

              {check.code && (
                <div className="mt-2.5 flex flex-wrap items-start gap-2">
                  <pre className="min-w-0 max-w-full overflow-x-auto rounded-md border bg-background px-2 py-1.5 font-mono text-[0.72rem] leading-relaxed">
                    {check.code}
                  </pre>
                  <CopyButton value={check.code} label="Copy SQL" />
                </div>
              )}
            </div>
            <StateLabel state={check.state} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function StateIcon({ state }: { state: CheckState }) {
  const Icon = state === "ready" ? CircleCheck : state === "blocking" ? CircleX : CircleAlert;
  return (
    <Icon
      aria-hidden
      className={cn(
        "mt-0.5 size-4 shrink-0",
        state === "ready" && "text-success",
        state === "missing" && "text-warning",
        state === "blocking" && "text-destructive",
      )}
    />
  );
}

function StateLabel({ state }: { state: CheckState }) {
  const text = state === "ready" ? "Ready" : state === "blocking" ? "Required" : "Not set";
  return (
    <span
      className={cn(
        "h-fit shrink-0 rounded-md px-1.5 py-0.5 text-[0.7rem] font-medium",
        state === "ready" && "bg-success-soft text-success",
        state === "missing" && "bg-warning-soft text-warning",
        state === "blocking" && "bg-destructive/10 text-destructive",
      )}
    >
      {text}
    </span>
  );
}
