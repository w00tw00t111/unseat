"use server";

// Server actions for the ticket's Links and Recipients panels and the
// "Link to a ticket" dialog. Each one only turns UI input into a service
// call; the rules live in lib/services/ticket-links.ts and
// lib/services/recipients.ts (Rule 14).

import { refresh } from "next/cache";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as recipients from "@/lib/services/recipients";
import * as ticketLinks from "@/lib/services/ticket-links";
import type { ActionResult } from "./actions";

function failure(err: unknown): ActionResult {
  if (err instanceof ValidationFailed) {
    const first = Object.values(err.issues)[0];
    return { ok: false, message: first ?? err.message, issues: err.issues };
  }
  if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
  throw err;
}

/** Runs one change, then reloads the page's data so both panels and the timeline show it. */
async function attempt(run: () => Promise<unknown>, message: string): Promise<ActionResult> {
  try {
    await run();
  } catch (err) {
    return failure(err);
  }
  refresh();
  return { ok: true, message };
}

export async function addLinkAction(number: number, otherNumber: number, type: "related" | "duplicate_of"): Promise<ActionResult> {
  const { actor } = await requireStaff();
  return attempt(() => ticketLinks.addLink(actor, { number, otherNumber, type }), `Linked to #${otherNumber}`);
}

export async function removeLinkAction(number: number, linkId: string): Promise<ActionResult> {
  const { actor } = await requireStaff();
  return attempt(() => ticketLinks.removeLink(actor, { number, linkId }), "Link removed");
}

export async function addRecipientAction(number: number, address: string, name: string): Promise<ActionResult> {
  const { actor } = await requireStaff();
  return attempt(() => recipients.addRecipient(actor, { number, address, name: name || undefined }), "They'll get future replies");
}

export async function removeRecipientAction(number: number, address: string): Promise<ActionResult> {
  const { actor } = await requireStaff();
  return attempt(() => recipients.removeRecipient(actor, { number, address }), "They won't get future replies");
}
