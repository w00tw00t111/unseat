"use server";

// Server actions for merge and unmerge: the merge dialog (from the ticket's
// More menu and the inbox's bulk "Merge"), and the merged ticket's banner.
// Each one only turns UI input into a service call; the rules live in
// lib/services/ticket-merge.ts and ticket-unmerge.ts (Rule 14). Emails and
// workflows the change queued run after the response.

import { refresh } from "next/cache";
import { after } from "next/server";
import type { z } from "zod";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as merge from "@/lib/services/ticket-merge";
import * as mergeRead from "@/lib/services/ticket-merge-read";
import * as unmerge from "@/lib/services/ticket-unmerge";

type Failure = { ok: false; message: string; issues: Record<string, string> };
type Outcome<T> = { ok: true; data: T } | Failure;

function failure(err: unknown): Failure {
  if (err instanceof ValidationFailed) {
    const first = Object.values(err.issues)[0];
    return { ok: false, message: first ?? err.message, issues: err.issues };
  }
  if (err instanceof AppError)
    return { ok: false, message: err.message, issues: {} };
  throw err;
}

async function attempt<T>(run: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (err) {
    return failure(err);
  }
}

export async function mergeCandidatesAction(
  number: number,
  query: string,
): Promise<Outcome<mergeRead.MergeCandidateDto[]>> {
  const { actor } = await requireStaff();
  return attempt(() => mergeRead.mergeCandidates(actor, { number, query }));
}

export async function previewMergeAction(
  primaryNumber: number,
  secondaryNumbers: number[],
): Promise<Outcome<merge.MergePreviewDto>> {
  const { actor } = await requireStaff();
  return attempt(() =>
    merge.previewMerge(actor, { primaryNumber, secondaryNumbers }),
  );
}

export async function mergeAction(
  input: z.input<typeof merge.MergeInput>,
): Promise<Outcome<merge.MergeResult>> {
  const { actor } = await requireStaff();
  const result = await attempt(() => merge.merge(actor, input));
  if (result.ok) {
    const done = result.data;
    after(() => merge.runMergeFollowUps(done));
    refresh();
  }
  return result;
}

export async function previewUnmergeAction(
  number: number,
): Promise<Outcome<unmerge.UnmergePreviewDto>> {
  const { actor } = await requireStaff();
  return attempt(() => unmerge.previewUnmerge(actor, { number }));
}

export async function unmergeAction(
  input: z.input<typeof unmerge.UnmergeInput>,
): Promise<Outcome<unmerge.UnmergeResult>> {
  const { actor } = await requireStaff();
  const result = await attempt(() => unmerge.unmerge(actor, input));
  if (result.ok) {
    const done = result.data;
    after(() => unmerge.runUnmergeFollowUps(done));
    refresh();
  }
  return result;
}
