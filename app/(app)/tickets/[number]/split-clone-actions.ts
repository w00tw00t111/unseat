"use server";

// Server actions for splitting and cloning a ticket. Each only turns the
// dialog's input into a service call (Rule 14); the rules live in
// lib/services/ticket-split.ts and ticket-clone.ts. Emails, file copies and
// the AI follow-up run after the response.

import { refresh } from "next/cache";
import { after } from "next/server";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as ticketClone from "@/lib/services/ticket-clone";
import * as ticketSplit from "@/lib/services/ticket-split";
import * as tickets from "@/lib/services/tickets";

type Failure = { ok: false; message: string; issues: Record<string, string> };

function failure(err: unknown): Failure {
  if (err instanceof ValidationFailed) {
    return { ok: false, message: Object.values(err.issues)[0] ?? err.message, issues: err.issues };
  }
  if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
  throw err;
}

export type SplitDefaultsResult = { ok: true; defaults: ticketSplit.SplitDefaults } | Failure;

export async function splitDefaultsAction(input: ticketSplit.SplitDefaultsInputType): Promise<SplitDefaultsResult> {
  const { actor } = await requireStaff();
  try {
    return { ok: true, defaults: await ticketSplit.splitDefaults(actor, input) };
  } catch (err) {
    return failure(err);
  }
}

export type SplitActionResult = { ok: true; newNumber: number; message: string } | Failure;

export async function splitTicketAction(input: ticketSplit.SplitTicketInput): Promise<SplitActionResult> {
  const { actor } = await requireStaff();
  let result: ticketSplit.SplitResult;
  try {
    result = await ticketSplit.split(actor, input);
  } catch (err) {
    return failure(err);
  }
  after(async () => {
    await tickets.runPendingWork(result.newNumber);
    await tickets.runPendingWork(input.number);
  });
  refresh();
  const message = [`Opened #${result.newNumber}`, ...result.warnings].join(". ");
  return { ok: true, newNumber: result.newNumber, message };
}

export type CloneDefaultsResult = { ok: true; defaults: ticketClone.CloneDefaults } | Failure;

export async function cloneDefaultsAction(number: number): Promise<CloneDefaultsResult> {
  const { actor } = await requireStaff();
  try {
    return { ok: true, defaults: await ticketClone.cloneDefaults(actor, { number }) };
  } catch (err) {
    return failure(err);
  }
}

export type CloneActionResult = { ok: true; newNumbers: number[]; message: string } | Failure;

export async function cloneTicketAction(input: ticketClone.CloneTicketInput): Promise<CloneActionResult> {
  const { actor } = await requireStaff();
  let result: ticketClone.CloneResult;
  try {
    result = await ticketClone.clone(actor, input);
  } catch (err) {
    return failure(err);
  }
  after(async () => {
    for (const number of result.newNumbers) await tickets.runPendingWork(number);
  });
  refresh();
  const opened = result.newNumbers.map((n) => `#${n}`).join(", ");
  return { ok: true, newNumbers: result.newNumbers, message: [`Opened ${opened}`, ...result.warnings].join(". ") };
}
