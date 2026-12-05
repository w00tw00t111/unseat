"use server";

// Server actions for the ticket page. Each one only turns UI input into a
// service call; the rules live in lib/services/tickets.ts (Rule 14).
// Emails and notifications the change queued go out after the response, so
// the agent's click comes back right away.

import { refresh } from "next/cache";
import { after } from "next/server";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as tickets from "@/lib/services/tickets";

export type ActionResult = { ok: true; message: string } | { ok: false; message: string; issues: Record<string, string> };

function failure(err: unknown): ActionResult {
  if (err instanceof ValidationFailed) {
    const first = Object.values(err.issues)[0];
    return { ok: false, message: first ?? err.message, issues: err.issues };
  }
  if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
  throw err;
}

export type TicketPatch = Omit<Parameters<typeof tickets.update>[1], "number">;

/** Change one or more fields on the ticket (sidebar, shortcuts). */
export async function updateTicketAction(number: number, patch: TicketPatch, message = "Saved"): Promise<ActionResult> {
  const { actor } = await requireStaff();
  try {
    await tickets.update(actor, { ...patch, number });
  } catch (err) {
    return failure(err);
  }
  after(() => tickets.runPendingWork(number));
  refresh();
  return { ok: true, message };
}

export type SendInput = {
  mode: "reply" | "note";
  bodyText: string;
  /** Applied after the reply, as its own change: "" leaves the status as it is. */
  status: "" | "pending" | "resolved";
};

/** Send a reply or add an internal note, then optionally set the status. */
export async function sendAction(number: number, input: SendInput): Promise<ActionResult> {
  const { actor } = await requireStaff();
  try {
    if (input.mode === "reply") await tickets.reply(actor, { number, bodyText: input.bodyText });
    else await tickets.addNote(actor, { number, bodyText: input.bodyText });
  } catch (err) {
    return failure(err);
  }

  let message = input.mode === "reply" ? "Reply sent" : "Note added";
  if (input.status) {
    try {
      await tickets.update(actor, { number, status: input.status });
      message += input.status === "resolved" ? ", ticket resolved" : ", set to pending";
    } catch (err) {
      // The reply already went out; say why the status didn't change.
      const result = failure(err);
      after(() => tickets.runPendingWork(number));
      refresh();
      return { ok: false, message: `${message}, but the status didn't change: ${result.message}`, issues: result.ok ? {} : result.issues };
    }
  }
  after(() => tickets.runPendingWork(number));
  refresh();
  return { ok: true, message };
}
