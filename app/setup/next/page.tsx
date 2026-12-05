// /setup/next: the steps after the first admin exists (prod spec Section 16,
// steps 3, 5 and 6). /setup itself is closed by now, so this page is for the
// signed-in admin only.

import { ArrowRight, Sparkles } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { saveAiSettingsAction, testAiConnectionAction } from "@/app/(app)/settings/ai/actions";
import { AiSettingsForm } from "@/components/ai/ai-settings-form";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { buttonVariants } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth/session";
import * as ai from "@/lib/services/ai";
import * as system from "@/lib/services/system";
import { cn } from "@/lib/utils";
import { StatusPanel } from "../status-panel";

export const metadata: Metadata = { title: "Finish setup" };

export const instant = false;

export default async function SetupNextPage() {
  await connection();
  const { user, actor } = await requireAdmin();
  const status = await system.getStatus();

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex h-14 items-center justify-between border-b px-4 sm:px-6">
        <span className="text-[0.95rem] font-semibold tracking-tight">Unseat</span>
        <ThemeSwitcher />
      </header>

      <main className="flex flex-1 justify-center px-4 py-10 sm:px-6 sm:py-16">
        <div className="enter w-full max-w-2xl">
          <p className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Setup · almost done</p>
          <h1 className="mt-2 text-3xl sm:text-4xl">Your helpdesk is ready, {user.name.split(" ")[0]}</h1>
          <p className="mt-3 max-w-xl text-[0.95rem] leading-relaxed text-muted-foreground">
            You&apos;re signed in as the first admin. Two optional steps make it smarter and keep SLAs on time. You can
            come back to both from Settings.
          </p>

          <section aria-labelledby="ai-heading" className="mt-8">
            <h2 id="ai-heading" className="flex items-center gap-2 text-sm">
              <Sparkles aria-hidden className="size-4 text-link" />
              Connect an AI provider
            </h2>
            <p className="mt-1 mb-3 text-[0.82rem] leading-snug text-muted-foreground">
              Optional. Paste an OpenAI or Anthropic key: it&apos;s stored encrypted and only the last 4 characters are
              ever shown. Without one, new tickets wait for a person.
            </p>
            {/* The same form as Settings → AI (owned by the AI settings page). */}
            <AiSettingsForm
              initial={await ai.getAiSettings(actor)}
              saveAction={saveAiSettingsAction}
              testAction={testAiConnectionAction}
              submitLabel="Save and continue"
              // The wizard's next step is the section below, not another page.
              nextHref="/setup/next#background-jobs"
            />
          </section>

          <h2 id="background-jobs" className="mt-10 scroll-mt-6 text-sm">
            Background jobs and status
          </h2>
          <p className="mt-1 mb-3 text-[0.82rem] leading-snug text-muted-foreground">
            {status.cronSecret
              ? "Background jobs are on."
              : "Copy the generated CRON_SECRET, add it as an environment variable (Vercel: Project → Settings → Environment Variables), then redeploy. Until then, SLA alerts and retries don't run."}
          </p>
          <StatusPanel status={status} />

          <div className="mt-8 flex justify-end">
            <Link href="/tickets" className={cn(buttonVariants(), "press h-11 w-full gap-2 sm:h-9 sm:w-auto")}>
              Open the inbox <ArrowRight aria-hidden className="size-4" />
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
