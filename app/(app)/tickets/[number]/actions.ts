"use server";

// Server actions for the ticket page. Each one only turns UI input into a
// service call; the rules live in lib/services/tickets.ts (Rule 14).
// Emails and notifications the change queued go out after the response, so
// the agent's click comes back right away.

import { refresh } from "next/cache";
import { after } from "next/server";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as ai from "@/lib/services/ai";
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

export type AiTextResult = { ok: true; text: string } | { ok: false; message: string };

/** Ask the AI for a short summary of the thread. Shown to the agent only; nothing is saved. */
export async function summarizeThreadAction(number: number): Promise<AiTextResult> {
  const { actor } = await requireStaff();
  try {
    const { summary } = await ai.summarizeThread(actor, { number });
    return { ok: true, text: summary };
  } catch (err) {
    // Conflict (AI not connected) and other app errors carry a message meant for people.
    if (err instanceof AppError) return { ok: false, message: err.message };
    throw err;
  }
}

/** Ask the AI to polish the agent's draft. The reply box keeps the old text for Undo. */
export async function improveReplyAction(number: number, draft: string): Promise<AiTextResult> {
  const { actor } = await requireStaff();
  try {
    const { reply } = await ai.improveReply(actor, { number, draft });
    return { ok: true, text: reply };
  } catch (err) {
    if (err instanceof ValidationFailed) return { ok: false, message: "Write a draft first, then improve it." };
    if (err instanceof AppError) return { ok: false, message: err.message };
    throw err;
  }
}

export type SendInput = {
  mode: "reply" | "note";
  /** The rich editor's HTML; cleaned on the server, which also derives the text version. */
  bodyHtml: string;
  /** Uploaded files shown as chips. Pictures in the HTML are found by the server. */
  attachmentIds: string[];
  /** Applied after the reply, as its own change: "" leaves the status as it is. */
  status: "" | "pending" | "resolved";
};

/** Send a reply or add an internal note, then optionally set the status. */
export async function sendAction(number: number, input: SendInput): Promise<ActionResult> {
  const { actor } = await requireStaff();
  try {
    const body = { number, bodyHtml: input.bodyHtml, attachmentIds: input.attachmentIds };
    if (input.mode === "reply") await tickets.reply(actor, body);
    else await tickets.addNote(actor, body);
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
