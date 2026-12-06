"use server";

// Server actions for HR Runbooks: preview and start (/runbooks/new), and
// change the date or cancel (the Runbook panel on the ticket page). Each one
// only turns UI input into a service call; the rules live in
// lib/services/runbooks.ts (Rule 14). Emails and workflows the change
// queued run after the response, so the click comes back right away.

import { refresh } from "next/cache";
import { after } from "next/server";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as runbooks from "@/lib/services/runbooks";
import * as tickets from "@/lib/services/tickets";

type Failure = { ok: false; message: string; issues: Record<string, string> };

function failure(err: unknown): Failure {
  if (err instanceof ValidationFailed) {
    const first = Object.values(err.issues)[0];
    return { ok: false, message: first ?? err.message, issues: err.issues };
  }
  if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
  throw err;
}

export type RunbookFormInput = Parameters<typeof runbooks.start>[1];

export async function previewRunbookAction(input: RunbookFormInput): Promise<{ ok: true; preview: runbooks.RunbookPreviewDto } | Failure> {
  const { actor } = await requireStaff();
  try {
    return { ok: true, preview: await runbooks.preview(actor, input) };
  } catch (err) {
    return failure(err);
  }
}

export async function startRunbookAction(input: RunbookFormInput): Promise<{ ok: true; number: number } | Failure> {
  const { actor } = await requireStaff();
  try {
    const { number } = await runbooks.start(actor, input);
    after(() => tickets.runPendingWork(number));
    return { ok: true, number };
  } catch (err) {
    return failure(err);
  }
}

export async function changeRunbookDateAction(input: Parameters<typeof runbooks.changeAnchor>[1]): Promise<{ ok: true; message: string } | Failure> {
  const { actor } = await requireStaff();
  try {
    const { moved } = await runbooks.changeAnchor(actor, input);
    refresh();
    return { ok: true, message: moved === 1 ? "Date changed. 1 open task moved." : `Date changed. ${moved} open tasks moved.` };
  } catch (err) {
    return failure(err);
  }
}

export async function cancelRunbookAction(input: Parameters<typeof runbooks.cancel>[1]): Promise<{ ok: true; message: string } | Failure> {
  const { actor } = await requireStaff();
  try {
    const { closedTasks } = await runbooks.cancel(actor, input);
    after(() => tickets.runPendingWork(input.number));
    refresh();
    return { ok: true, message: closedTasks === 1 ? "Runbook cancelled. 1 open task closed." : `Runbook cancelled. ${closedTasks} open tasks closed.` };
  } catch (err) {
    return failure(err);
  }
}
