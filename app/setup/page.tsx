// /setup: the first page a new install shows.
//
// Step 1 shows what is connected and how to fix what isn't. The wizard itself
// (organisation, first admin, AI key, demo data) is added in the next steps.
// Once an admin exists, /setup is closed for good.

import { randomBytes } from "node:crypto";
import { CircleAlert, CircleCheck, CircleX } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { CopyButton } from "@/components/copy-button";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import * as system from "@/lib/services/system";
import { cn } from "@/lib/utils";
import { toStatusChecks, type CheckState } from "./status-checks";

export const metadata: Metadata = { title: "Set up" };

// This page reads live status on every request; there's nothing to prerender.
export const instant = false;

const SETUP_STEPS = [
  { title: "Organisation", text: "Your team's name and the support address customers email." },
  { title: "First admin", text: "Your name, email and password." },
  { title: "AI provider", text: "An OpenAI or Anthropic key, stored encrypted. You can skip it." },
  { title: "Demo data", text: "Sample tickets and knowledge base articles for a test drive." },
];

export default async function SetupPage() {
  await connection();
  const status = await system.getStatus();

  // Rule: /setup is disabled once an admin exists.
  if (status.adminExists) redirect("/login");

  const checks = toStatusChecks(status);
  const readyCount = checks.filter((c) => c.state === "ready").length;
  // A fresh random value the admin can paste as CRON_SECRET. Generated per
  // request and never stored, so showing it reveals nothing.
  const suggestedCronSecret = status.cronSecret ? null : randomBytes(24).toString("base64url");

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex h-14 items-center justify-between border-b px-4 sm:px-6">
        <span className="text-[0.95rem] font-semibold tracking-tight">Unseat</span>
        <ThemeSwitcher />
      </header>

      <main className="flex flex-1 justify-center px-4 py-10 sm:px-6 sm:py-16">
        <div className="enter w-full max-w-2xl">
          <p className="font-mono text-xs uppercase tracking-wider text-muted-foreground">First-run setup</p>
          <h1 className="mt-2 text-3xl sm:text-4xl">Set up your Unseat helpdesk</h1>
          <p className="mt-3 max-w-xl text-[0.95rem] leading-relaxed text-muted-foreground">
            Open-source helpdesk for IT teams, $0 per seat. Connect the services below, then create the
            first admin account.
          </p>

          <section aria-labelledby="status-heading" className="mt-8 rounded-xl border bg-card">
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
                  </div>
                  <StateLabel state={check.state} />
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="steps-heading" className="mt-8">
            <h2 id="steps-heading" className="text-sm">
              Setup steps after this page
            </h2>
            <ol className="mt-3 grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2">
              {SETUP_STEPS.map((step, i) => (
                <li key={step.title} className="flex gap-3 bg-card px-4 py-3.5">
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                  <div>
                    <p className="text-sm font-medium">{step.title}</p>
                    <p className="mt-0.5 text-[0.82rem] leading-snug text-muted-foreground">{step.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </main>
    </div>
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
