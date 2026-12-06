"use server";

// Server actions for the AI suggestion banner on the ticket page. Each one
// only turns a click into a service call; the rules (who may approve, Rule 8)
// live in lib/services/suggestions.ts. Emails a merge or split queued go out
// after the response.

import { refresh } from "next/cache";
import { after } from "next/server";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as suggestions from "@/lib/services/suggestions";
import * as ticketMerge from "@/lib/services/ticket-merge";
import * as tickets from "@/lib/services/tickets";

export type SuggestionResult = { ok: true; message: string; numbers?: number[] } | { ok: false; message: string };

function failure(err: unknown): SuggestionResult {
  if (err instanceof ValidationFailed) return { ok: false, message: Object.values(err.issues)[0] ?? err.message };
  if (err instanceof AppError) return { ok: false, message: err.message };
  throw err;
}

/** Sends what the change queued (notices, notifications) for each ticket, after the response. */
function runWork(numbers: number[]) {
  after(async () => {
    for (const n of new Set(numbers)) await tickets.runPendingWork(n);
  });
}

export async function dismissSuggestionAction(actionIds: string[]): Promise<SuggestionResult> {
  const { actor } = await requireStaff();
  try {
    await suggestions.dismiss(actor, { actionIds });
  } catch (err) {
    return failure(err);
  }
  refresh();
  return { ok: true, message: "Suggestion dismissed. It won't come back." };
}

export async function linkInsteadAction(number: number, actionId: string): Promise<SuggestionResult> {
  const { actor } = await requireStaff();
  try {
    const { linked } = await suggestions.linkInstead(actor, { actionId });
    runWork([number, linked]);
  } catch (err) {
    return failure(err);
  }
  refresh();
  return { ok: true, message: "Linked as related." };
}

export async function approveMergeAction(input: Parameters<typeof suggestions.approveMerge>[1]): Promise<SuggestionResult> {
  const { actor } = await requireStaff();
  try {
    const result = await suggestions.approveMerge(actor, input);
    // The merge's emails, ticket.merged workflows and summary refresh.
    after(() => ticketMerge.runMergeFollowUps(result));
    refresh();
    return { ok: true, message: `Merged into #${result.primaryNumber}.`, numbers: [result.primaryNumber] };
  } catch (err) {
    return failure(err);
  }
}

export async function approveSplitAction(input: Parameters<typeof suggestions.approveSplit>[1]): Promise<SuggestionResult> {
  const { actor } = await requireStaff();
  try {
    const { newNumbers } = await suggestions.approveSplit(actor, input);
    runWork([input.number, ...newNumbers]);
    refresh();
    return { ok: true, message: `Opened ${newNumbers.map((n) => `#${n}`).join(", ")}.`, numbers: newNumbers };
  } catch (err) {
    return failure(err);
  }
}

/** After the merge preview merged an AI suggestion: record who approved it on the timeline. */
export async function recordMergeApprovedAction(actionId: string): Promise<SuggestionResult> {
  const { actor } = await requireStaff();
  try {
    await suggestions.recordMergeApproved(actor, { actionId });
  } catch (err) {
    return failure(err);
  }
  return { ok: true, message: "Recorded." };
}
