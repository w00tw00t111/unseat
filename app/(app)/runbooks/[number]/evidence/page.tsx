// /runbooks/[number]/evidence: the printable evidence report for one runbook,
// addressed by its runbook ticket's number like every ticket. Who did each
// task and when, approvals and emailed link uses, from the ticket history.
// "Print or save as PDF" uses the browser's own print dialog.

import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { EvidenceReport } from "@/components/runbook-evidence/evidence-report";
import { PrintButton } from "@/components/runbook-evidence/print-button";
import { EvidencePrintStyles } from "@/components/runbook-evidence/print-styles";
import { requireStaff } from "@/lib/auth/session";
import { NotFound } from "@/lib/errors";
import * as evidence from "@/lib/services/runbook-evidence";

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export async function generateMetadata({ params }: PageProps<"/runbooks/[number]/evidence">): Promise<Metadata> {
  const { number } = await params;
  // Also the PDF's default file name in most browsers.
  return { title: `Evidence report, runbook #${number}` };
}

export default async function EvidencePage({ params }: PageProps<"/runbooks/[number]/evidence">) {
  await connection();
  const { actor } = await requireStaff();
  const number = Number((await params).number);
  if (!Number.isSafeInteger(number) || number <= 0) notFound();

  let report: evidence.EvidenceReportDto;
  try {
    report = await evidence.get(actor, { number });
  } catch (err) {
    // A ticket that isn't a runbook, or one this person may not see, is simply not found.
    if (err instanceof NotFound) notFound();
    throw err;
  }

  return (
    <>
      <EvidencePrintStyles />
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-4 sm:px-6 print:hidden">
        <Link
          href={`/tickets/${number}`}
          className="press inline-flex h-11 items-center gap-1.5 rounded-lg px-2 text-[0.85rem] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="size-4" />
          Runbook #{number}
        </Link>
        <PrintButton />
      </div>
      <EvidenceReport report={report} />
    </>
  );
}
