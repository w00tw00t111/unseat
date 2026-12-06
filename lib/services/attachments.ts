// Attachments service: files agents upload for a reply or note, and opening
// any file on a ticket (uploaded or received by email).
//
// An upload exists before its message: the row starts with message_id empty,
// and sending the reply (lib/services/tickets.ts) claims it. Uploads never
// sent are removed by the sweep after a day.
//
// Two ways in, one result:
// - Plain POST (local disk, Docker): uploadAttachment() stores the file and
//   the row in one go.
// - Direct to the store (Vercel Blob, so big files skip the 4.5 MB request
//   limit): startUpload() reserves a row and the exact path, the browser
//   uploads with a token only that path accepts (checkDirectUploadToken),
//   then completeUpload() checks what actually arrived. Until then
//   uploaded_at is empty and the row can't be sent or opened.

import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getBlobStore } from "@/lib/adapters/blob";
import type { BlobStore } from "@/lib/adapters/blob/types";
import { isBlockedFile, MAX_FILE_BYTES, formatBytes } from "@/lib/attachments/rules";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import { attachments, messages, tickets } from "@/lib/db/schema";
import { AppError, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { parseInput } from "./shared";

/** What the editor needs to show and send an uploaded file. */
export type AttachmentDto = {
  id: string;
  filename: string;
  size: number;
  contentType: string;
  /** The one address for this file: /api/attachments/<id>. */
  url: string;
  inline: boolean;
};

/** How the browser should upload: straight to the store, by POST, or not at all. */
export type UploadMode = "direct" | "post" | "none";

/** No file storage is set up, so there's nowhere to put uploads (Rule 11). */
export class StorageNotConfigured extends AppError {
  constructor() {
    super("StorageNotConfigured", 503, "File storage isn't set up, so files can't be attached. See Settings → Status.");
  }
}

/** Uploads never sent are removed after this long. */
export const UNSENT_UPLOAD_TTL_HOURS = 24;
/** How many unsent uploads one sweep removes; the next sweep takes the rest. */
const CLEANUP_BATCH = 200;

const Filename = z.string().trim().min(1).max(255);
const ContentType = z.string().trim().max(255);

export const UploadAttachmentInput = z.object({
  ticketNumber: z.number().int().positive(),
  filename: Filename,
  contentType: ContentType,
  data: z.instanceof(Buffer),
});

export const StartUploadInput = z.object({
  ticketNumber: z.number().int().positive(),
  filename: Filename,
  contentType: ContentType,
  size: z.number().int().min(0),
});

export const CompleteUploadInput = z.object({ id: z.string().uuid() });
export const DirectUploadTokenInput = z.object({ id: z.string().uuid(), pathname: z.string().min(1) });
export const GetAttachmentInput = z.object({ id: z.string().uuid() });

export function attachmentUrl(id: string): string {
  return `/api/attachments/${id}`;
}

/** "Q3 report (final).pdf" -> "Q3_report_final_.pdf": safe in a storage path, extension kept. */
export function safeFilename(filename: string): string {
  return filename.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(-100) || "file";
}

function normalType(contentType: string): string {
  return contentType.trim().toLowerCase() || "application/octet-stream";
}

/** Refuses files that are too big or could run code, with a sentence the editor can show. */
function checkFile(filename: string, contentType: string, size: number): void {
  if (isBlockedFile({ filename, contentType })) {
    throw new ValidationFailed({ file: `"${filename}" can't be attached: files of this kind can run code.` });
  }
  if (size > MAX_FILE_BYTES) {
    throw new ValidationFailed({
      file: `"${filename}" is ${formatBytes(size)}. Files can be up to ${formatBytes(MAX_FILE_BYTES)}.`,
    });
  }
}

function requireStore(): BlobStore {
  const store = getBlobStore();
  if (!store) throw new StorageNotConfigured();
  return store;
}

export function uploadMode(): UploadMode {
  const store = getBlobStore();
  if (!store) return "none";
  return store.directUpload ? "direct" : "post";
}

/** The ticket an upload is for, after checking the actor may upload to it. */
async function ticketForUpload(actor: Actor, ticketNumber: number): Promise<{ id: string }> {
  const rows = await getDb()
    .select({ id: tickets.id, requesterId: tickets.requesterId, teamId: tickets.teamId, assigneeId: tickets.assigneeId })
    .from(tickets)
    .where(eq(tickets.number, ticketNumber))
    .limit(1);
  const ticket = rows[0];
  if (!ticket) throw new NotFound(`Ticket #${ticketNumber} not found`);
  assertCan(actor, "attachment.upload", { requesterId: ticket.requesterId });
  // Another team's ticket looks like it doesn't exist.
  await assertTicketVisible(actor, ticket, getDb(), `Ticket #${ticketNumber} not found`);
  if (!actor.id) throw new Forbidden("Uploads need a person or key to belong to");
  return ticket;
}

type Row = typeof attachments.$inferSelect;

function toDto(row: Pick<Row, "id" | "filename" | "size" | "contentType" | "inline">): AttachmentDto {
  return {
    id: row.id,
    filename: row.filename,
    size: row.size,
    contentType: row.contentType,
    url: attachmentUrl(row.id),
    inline: row.inline,
  };
}

/** Plain POST: store the file, then its row. */
export async function uploadAttachment(actor: Actor, input: z.infer<typeof UploadAttachmentInput>): Promise<AttachmentDto> {
  const { ticketNumber, filename, contentType, data } = parseInput(UploadAttachmentInput, input);
  const ticket = await ticketForUpload(actor, ticketNumber);
  const type = normalType(contentType);
  checkFile(filename, type, data.length);
  const store = requireStore();

  const id = randomUUID();
  const blobKey = `uploads/${ticket.id}/${id}/${safeFilename(filename)}`;
  await store.put(blobKey, data, type);
  try {
    const [row] = await getDb()
      .insert(attachments)
      .values({ id, ticketId: ticket.id, uploadedBy: actor.id, filename, contentType: type, size: data.length, blobKey })
      .returning();
    return toDto(row);
  } catch (err) {
    await store.delete(blobKey).catch(() => {});
    throw err;
  }
}

/** Direct upload, step 1: reserve the row and the exact path the browser may upload to. */
export async function startUpload(
  actor: Actor,
  input: z.infer<typeof StartUploadInput>,
): Promise<{ id: string; pathname: string }> {
  const { ticketNumber, filename, contentType, size } = parseInput(StartUploadInput, input);
  const ticket = await ticketForUpload(actor, ticketNumber);
  const type = normalType(contentType);
  checkFile(filename, type, size);
  if (!requireStore().directUpload) throw new ValidationFailed({ file: "This install takes uploads by POST." });

  const id = randomUUID();
  const blobKey = `uploads/${ticket.id}/${id}/${safeFilename(filename)}`;
  await getDb()
    .insert(attachments)
    // uploaded_at stays empty until completeUpload() has seen the file.
    .values({ id, ticketId: ticket.id, uploadedBy: actor.id, filename, contentType: type, size, blobKey, uploadedAt: null });
  return { id, pathname: blobKey };
}

/** The actor's own reserved upload that hasn't arrived yet, or null. */
async function pendingUpload(actor: Actor, id: string): Promise<Row | null> {
  if (!actor.id) return null;
  const rows = await getDb()
    .select()
    .from(attachments)
    .where(and(eq(attachments.id, id), eq(attachments.uploadedBy, actor.id), isNull(attachments.messageId)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Direct upload, step 2 (called before the store issues a token): the path
 * must be exactly the one reserved for this actor's unfinished upload. That's
 * what stops anyone uploading over, or claiming, any other file.
 */
export async function checkDirectUploadToken(actor: Actor, input: z.infer<typeof DirectUploadTokenInput>): Promise<void> {
  const { id, pathname } = parseInput(DirectUploadTokenInput, input);
  assertCan(actor, "attachment.upload");
  const row = await pendingUpload(actor, id);
  if (!row || row.uploadedAt !== null || row.blobKey !== pathname) {
    throw new Forbidden("That upload isn't yours, or it's already finished");
  }
}

/** Direct upload, step 3: check what actually arrived, then make the row usable. */
export async function completeUpload(actor: Actor, input: z.infer<typeof CompleteUploadInput>): Promise<AttachmentDto> {
  const { id } = parseInput(CompleteUploadInput, input);
  assertCan(actor, "attachment.upload");
  const row = await pendingUpload(actor, id);
  if (!row) throw new NotFound("Upload not found");
  if (row.uploadedAt) return toDto(row); // finished already; safe to ask twice

  const store = requireStore();
  const info = await store.head(row.blobKey);
  if (!info) throw new ValidationFailed({ file: `"${row.filename}" didn't finish uploading. Try again.` });

  // The store's own type wins over what the browser claimed, unless it has none.
  const type = info.contentType && info.contentType !== "application/octet-stream" ? normalType(info.contentType) : row.contentType;
  try {
    checkFile(row.filename, type, info.size);
  } catch (err) {
    await store.delete(row.blobKey).catch(() => {});
    await getDb().delete(attachments).where(and(eq(attachments.id, id), isNull(attachments.messageId)));
    throw err;
  }

  const [updated] = await getDb()
    .update(attachments)
    .set({ size: info.size, contentType: type, uploadedAt: new Date() })
    .where(eq(attachments.id, id))
    .returning();
  return toDto(updated);
}

export type OpenedAttachment = { attachment: AttachmentDto; body: ReadableStream };

/**
 * Opens a file for download. Staff only, through can() against the file's
 * ticket. An upload not sent yet is visible only to the person who uploaded it.
 */
export async function openAttachment(actor: Actor, input: z.infer<typeof GetAttachmentInput>): Promise<OpenedAttachment> {
  const { id } = parseInput(GetAttachmentInput, input);
  const rows = await getDb()
    .select({
      id: attachments.id,
      filename: attachments.filename,
      size: attachments.size,
      contentType: attachments.contentType,
      inline: attachments.inline,
      blobKey: attachments.blobKey,
      messageId: attachments.messageId,
      uploadedBy: attachments.uploadedBy,
      uploadedAt: attachments.uploadedAt,
      ticketId: tickets.id,
      requesterId: tickets.requesterId,
      teamId: tickets.teamId,
      assigneeId: tickets.assigneeId,
    })
    .from(attachments)
    .leftJoin(messages, eq(messages.id, attachments.messageId))
    // Older rows may only know their ticket through their message.
    .innerJoin(tickets, eq(tickets.id, sql`coalesce(${attachments.ticketId}, ${messages.ticketId})`))
    .where(eq(attachments.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) throw new NotFound("File not found");
  assertCan(actor, "attachment.read", { requesterId: row.requesterId });
  // A file on another team's ticket is "not found", like the ticket itself.
  await assertTicketVisible(actor, { id: row.ticketId, teamId: row.teamId, assigneeId: row.assigneeId, requesterId: row.requesterId }, getDb(), "File not found");
  // Unsent or unfinished uploads look like they don't exist to anyone else.
  if (!row.uploadedAt || (row.messageId === null && row.uploadedBy !== actor.id)) throw new NotFound("File not found");

  const body = await requireStore().get(row.blobKey);
  return { attachment: toDto(row), body };
}

/**
 * Removes uploads still unsent a day later: the row first (only while it's
 * still unsent, so a reply sent at the same moment keeps its file), then the
 * file. Called by the sweep.
 */
export async function cleanupUnsentUploads(actor: Actor): Promise<{ deleted: number; fileErrors: number }> {
  assertCan(actor, "settings.manage");
  const cutoff = new Date(Date.now() - UNSENT_UPLOAD_TTL_HOURS * 60 * 60 * 1000);
  const db = getDb();
  const due = db
    .select({ id: attachments.id })
    .from(attachments)
    .where(and(isNull(attachments.messageId), lt(attachments.createdAt, cutoff)))
    .orderBy(asc(attachments.createdAt))
    .limit(CLEANUP_BATCH);
  const removed = await db
    .delete(attachments)
    .where(and(sql`${attachments.id} in (${due})`, isNull(attachments.messageId)))
    .returning({ blobKey: attachments.blobKey });

  const store = getBlobStore();
  let fileErrors = 0;
  for (const { blobKey } of removed) {
    try {
      await store?.delete(blobKey);
    } catch (err) {
      fileErrors++;
      console.error("attachments: could not delete unsent upload file", blobKey, err);
    }
  }
  return { deleted: removed.length, fileErrors };
}
