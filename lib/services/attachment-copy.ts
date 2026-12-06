// Copying files from one ticket to another (clone, and split's excerpt mode).
//
// A copy gets its own bytes under its own blob key; two tickets never share
// a blob_key. Otherwise cleaning up or deleting one ticket's file could
// break the other ticket's copy.
//
// How a copy happens, the same on Vercel and Azure Container Apps:
//   1. Inside the clone/split transaction, each copy gets an attachments row
//      with a new blob key and uploaded_at null (not downloadable yet), and
//      an "attachments.copy" job keyed `clone:<new attachment id>`.
//   2. Small copies run right away in the same request, after the commit
//      (runCopiesNow). Big ones are left to the job runner, so the request
//      stays short on a serverless host.
//   3. Anything that failed stays pending and /api/internal/sweep retries it.
//
// The job is idempotent: a copy already marked uploaded is skipped, and a
// file already at the new key (a retry after the upload but before the
// database update) is not uploaded again. Only the BlobStore interface is
// used, so local disk, Vercel Blob and (later) Azure Blob all work.

import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getBlobStore } from "@/lib/adapters/blob";
import { getDb } from "@/lib/db/client";
import { attachments, jobs } from "@/lib/db/schema";
import { MAX_MESSAGE_BYTES } from "@/lib/attachments/rules";
import type { Tx } from "./messages";

export const ATTACHMENT_COPY_JOB = "attachments.copy";

/** Copies up to this many bytes in total run in the request; more go to the job runner. */
export const INLINE_COPY_BYTES = MAX_MESSAGE_BYTES;

const CopyPayload = z.object({
  /** The new (copy's) attachments row. */
  attachmentId: z.string().uuid(),
  /** Where the original file's bytes are. */
  fromKey: z.string().min(1),
  /** The copy's ticket, so runTicketJobs picks the job up after the request. */
  ticketId: z.string().uuid(),
});

type SourceFile = typeof attachments.$inferSelect;

/** Same rule as uploads: keep letters, digits, dots, dashes and underscores. */
function keySafeName(filename: string): string {
  return filename.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120) || "file";
}

export type PlannedCopy = { sourceId: string; copyId: string; jobKey: string; size: number };

/**
 * Inside the caller's transaction: add a not-yet-uploaded copy of each file
 * to `target` and queue its copy job. `inline` keeps the picture-in-HTML
 * flags (clone copies the HTML too); excerpts are text only, so their copies
 * are plain attachments. Returns the old-id to new-id pairs.
 */
export async function planCopies(
  tx: Tx,
  input: { files: SourceFile[]; target: { ticketId: string; messageId: string }; keepInline: boolean; uploadedBy: string | null },
): Promise<PlannedCopy[]> {
  const planned: PlannedCopy[] = [];
  for (const file of input.files) {
    const copyId = randomUUID();
    const inline = input.keepInline && file.inline;
    await tx.insert(attachments).values({
      id: copyId,
      messageId: input.target.messageId,
      ticketId: input.target.ticketId,
      uploadedBy: input.uploadedBy,
      filename: file.filename,
      contentType: file.contentType,
      size: file.size,
      blobKey: `copies/${input.target.ticketId}/${copyId}/${keySafeName(file.filename)}`,
      // Same rule as replies: the Content-ID is derived from the file's own id.
      contentId: inline ? `${copyId}@unseat` : null,
      inline,
      // Not downloadable until the bytes are there (openAttachment checks it).
      uploadedAt: null,
    });
    const jobKey = `clone:${copyId}`;
    await tx
      .insert(jobs)
      .values({ type: ATTACHMENT_COPY_JOB, payload: { attachmentId: copyId, fromKey: file.blobKey, ticketId: input.target.ticketId }, idempotencyKey: jobKey })
      .onConflictDoNothing({ target: jobs.idempotencyKey });
    planned.push({ sourceId: file.id, copyId, jobKey, size: file.size });
  }
  return planned;
}

/**
 * Copy one file. The job runner calls this for "attachments.copy". Throws
 * when the store is missing or the source can't be read, so the job is
 * retried with back-off.
 */
export async function runAttachmentCopyJob(payload: unknown): Promise<"done"> {
  const { attachmentId, fromKey } = CopyPayload.parse(payload);
  const db = getDb();
  const [copy] = await db.select().from(attachments).where(eq(attachments.id, attachmentId));
  // The copy's ticket was deleted, or it's already done: nothing to do.
  if (!copy || copy.uploadedAt) return "done";

  const store = getBlobStore();
  if (!store) throw new Error("Can't copy the file: no file storage is configured");

  // A retry after the upload worked but before the row was updated: the
  // bytes are already there, so only the row needs finishing.
  const existing = await store.head(copy.blobKey);
  if (!existing) {
    const bytes = Buffer.from(await new Response(await store.get(fromKey)).arrayBuffer());
    await store.put(copy.blobKey, bytes, copy.contentType);
  }
  await db.update(attachments).set({ uploadedAt: new Date() }).where(eq(attachments.id, attachmentId));
  return "done";
}

/**
 * Run the copy jobs of a clone or split now, when they're small enough to
 * fit in the request. Each goes through the job runner, so a job the sweep
 * picks up at the same moment still runs only once. Failures stay pending.
 */
export async function runCopiesNow(planned: PlannedCopy[]): Promise<void> {
  const total = planned.reduce((sum, p) => sum + p.size, 0);
  if (planned.length === 0 || total > INLINE_COPY_BYTES) return;
  const db = getDb();
  const rows = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.type, ATTACHMENT_COPY_JOB), inArray(jobs.idempotencyKey, planned.map((p) => p.jobKey))));
  // Loaded on demand: the job runner (intake) imports this file for the handler.
  const { runInboxJob } = await import("./intake");
  for (const row of rows) await runInboxJob(row.id);
}
