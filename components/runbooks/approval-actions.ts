"use server";

// Approve or reject a runbook approval task from its ticket page. The rules
// live in lib/services/runbook-tasks.ts (Rule 14); this only passes the
// click on, then runs what the decision set off after answering.

import { refresh } from "next/cache";
import { after } from "next/server";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import { decideApproval } from "@/lib/services/runbook-tasks";
import * as tickets from "@/lib/services/tickets";

export type DecideApprovalResult = { ok: true; message: string } | { ok: false; message: string };

export async function decideApprovalAction(input: { number: number; decision: "approved" | "rejected"; reason?: string }): Promise<DecideApprovalResult> {
  const { actor } = await requireStaff();
  try {
    await decideApproval(actor, input);
  } catch (err) {
    if (err instanceof ValidationFailed) return { ok: false, message: Object.values(err.issues)[0] ?? err.message };
    if (err instanceof AppError) return { ok: false, message: err.message };
    throw err;
  }
  after(() => tickets.runPendingWork(input.number));
  refresh();
  return { ok: true, message: input.decision === "approved" ? "Approved" : "Rejected" };
}
