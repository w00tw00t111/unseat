"use server";

// Server actions for /settings/reporting. They only call the reporting
// access service and turn its errors into messages; the rules, the SQL and
// the audit log live in lib/services/reporting-access.ts (Rule 14).

import { refresh } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import * as reportingAccess from "@/lib/services/reporting-access";
import * as reportingAccessLegacy from "@/lib/services/reporting-access-legacy";

export type ReportingActionResult =
  | { ok: true; message: string; credentials?: reportingAccess.NewCredentials }
  | { ok: false; message: string };

async function attempt(
  work: () => Promise<{ message: string; credentials?: reportingAccess.NewCredentials }>,
): Promise<ReportingActionResult> {
  try {
    const result = await work();
    refresh();
    return { ok: true, ...result };
  } catch (err) {
    if (err instanceof AppError) return { ok: false, message: err.message };
    // Never log the error object itself: a failed role statement can echo its SQL.
    console.error("settings: reporting access change failed", (err as { code?: string })?.code ?? "unknown");
    return { ok: false, message: "Couldn't change reporting access. Try again in a moment." };
  }
}

export async function createReportingAccessAction(): Promise<ReportingActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => ({ message: "Reporting access created", credentials: await reportingAccess.create(actor) }));
}

export async function rotateReportingPasswordAction(input: { expiresIn90Days: boolean }): Promise<ReportingActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => ({
    message: "New password set. The old one no longer works.",
    credentials: await reportingAccess.rotate(actor, { expiresIn90Days: input.expiresIn90Days }),
  }));
}

export async function setPiiSharedAction(input: { shared: boolean }): Promise<ReportingActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await reportingAccess.setPiiShared(actor, { shared: input.shared });
    return { message: input.shared ? "Personal data is now shared" : "Personal data is no longer shared" };
  });
}

export async function removeReportingAccessAction(): Promise<ReportingActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await reportingAccess.remove(actor);
    return { message: "Reporting access removed" };
  });
}

export async function removeLegacyReportingAccessAction(): Promise<ReportingActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    const { dropped } = await reportingAccessLegacy.removeLegacy(actor);
    return {
      message: dropped
        ? "Old shared login removed"
        : "The old shared login can no longer read this database. Another database on this server still uses it.",
    };
  });
}
