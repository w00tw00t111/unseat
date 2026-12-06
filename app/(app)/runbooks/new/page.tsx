// /runbooks/new: start an onboarding or offboarding runbook.
// Pick the kind and template, fill in the person, the key date and the
// people involved, preview the dated task list, then Start. With
// ?from=<number> it starts a runbook HR asked for through the intake form,
// with the form's answers filled in.

import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { NewRunbookForm, type RunbookPrefill } from "@/components/runbooks/new-runbook-form";
import { requireStaff } from "@/lib/auth/session";
import { NotFound } from "@/lib/errors";
import * as runbooks from "@/lib/services/runbooks";

export const instant = false;

export const metadata: Metadata = { title: "New runbook" };

/** "15:00" for an instant, in a time zone. */
function timeIn(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });
}

export default async function NewRunbookPage({ searchParams }: PageProps<"/runbooks/new">) {
  await connection();
  const { actor } = await requireStaff();
  const from = Number((await searchParams).from);
  const [templates, timeZone] = await Promise.all([runbooks.activeTemplates(actor), runbooks.calendarTimeZone(actor)]);

  let prefill: RunbookPrefill | null = null;
  if (Number.isSafeInteger(from) && from > 0) {
    let requested: runbooks.RunbookDto;
    try {
      requested = await runbooks.get(actor, { number: from });
    } catch (err) {
      if (err instanceof NotFound) notFound();
      throw err;
    }
    // Already started (or cancelled): its ticket is the place to be.
    if (requested.state !== "requested") redirect(`/tickets/${from}`);
    prefill = {
      requestedNumber: from,
      kind: requested.kind,
      templateId: requested.template?.id ?? null,
      subject: requested.subject,
      anchorDate: requested.anchorDate,
      cutoffTime: requested.cutoffAt ? timeIn(requested.cutoffAt, timeZone) : null,
      stakeholders: requested.stakeholders.map((s) => ({ role: s.role, name: s.name ?? "", email: s.email })),
    };
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 sm:py-6">
      <Link
        href={prefill ? `/tickets/${prefill.requestedNumber}` : "/tickets"}
        className="press -ml-1 inline-flex h-11 items-center gap-1 rounded-md px-1 text-[0.82rem] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4" />
        {prefill ? `Back to request #${prefill.requestedNumber}` : "Back to inbox"}
      </Link>
      <h1 className="mt-2 text-xl sm:text-2xl">{prefill ? `Start runbook #${prefill.requestedNumber}` : "New runbook"}</h1>
      <p className="mt-1 max-w-prose text-[0.88rem] text-muted-foreground">
        One ticket for the person, plus a task ticket for every step, each due a number of business days from the key date.
      </p>
      <NewRunbookForm templates={templates} prefill={prefill} timeZone={timeZone} />
    </div>
  );
}
