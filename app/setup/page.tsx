// /setup: the first page a new install shows.
//
// Shows what is connected and how to fix what isn't, then the form that
// creates the organisation and the first admin. The AI key and background
// jobs come next, on /setup/next, once the admin is signed in.
// Once an admin exists, /setup is closed for good.

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import * as system from "@/lib/services/system";
import { SetupForm } from "./setup-form";
import { StatusPanel } from "./status-panel";

export const metadata: Metadata = { title: "Set up" };

// This page reads live status on every request; there's nothing to prerender.
export const instant = false;

export default async function SetupPage() {
  await connection();
  const status = await system.getStatus();

  // Rule: /setup is disabled once an admin exists.
  if (status.adminExists) redirect("/login");

  const databaseReady = status.database === "ready";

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
            Open-source helpdesk for IT teams, $0 per seat. Connect the services below, then create the first admin
            account.
          </p>

          <StatusPanel status={status} className="mt-8" />

          <section aria-labelledby="create-heading" className="mt-10">
            <h2 id="create-heading" className="text-lg">
              Create your helpdesk
            </h2>
            <p className="mt-1 mb-5 text-[0.88rem] leading-relaxed text-muted-foreground">
              {databaseReady
                ? "You become the first admin. After this, /setup closes and you invite your team from Settings."
                : "Connect the database first. This form opens once it shows Ready."}
            </p>
            <SetupForm needsToken={status.setupTokenRequired} disabled={!databaseReady} />
          </section>
        </div>
      </main>
    </div>
  );
}
