// "Capture" email driver for local development and tests.
//
// Instead of sending, it writes each outbound email as a JSON file, so tests
// can check what would have been sent and developers can open the exact email.
//
// File format (stable; e2e tests depend on it):
// - Folder: `.data/outbox` under the working folder, or EMAIL_OUTBOX_DIR when
//   set (relative to the working folder, or absolute).
// - One file per email, named `<epoch ms>-<8 hex chars>.json`, so sorting the
//   names gives send order. Nothing is ever deleted; tests filter by `to`.
// - JSON fields (an OutboundEmail from ./types plus `sentAt`):
//     from        { address, name? }
//     to          [{ address, name? }]
//     cc          [{ address, name? }]      (optional)
//     replyTo     { address, name? }        (optional)
//     subject     string
//     text        string
//     html        string                    (optional)
//     messageId   string, e.g. "<unseat-12-1a2b3c4d5e6f@acme.example>"
//     inReplyTo   string                    (optional)
//     references  string[]                  (optional)
//     autoSubmitted "auto-replied" | "auto-generated" (optional)
//     attachments [{ filename, contentType, size, contentId?, file }] (optional);
//                 each file's bytes are saved next to the JSON as `file`,
//                 named `<same name>.attachment-<n>`
//     sentAt      ISO 8601 timestamp

import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseDevInbound } from "./dev-inbound";
import type { EmailAdapter, OutboundEmail } from "./types";

export function outboxDir(): string {
  // Resolved from process.cwd() at runtime. The ignore comment stops the
  // bundler treating this as a build-time path, which would copy the whole
  // project into the standalone server folder.
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), process.env.EMAIL_OUTBOX_DIR || ".data/outbox");
}

export function createCaptureEmailAdapter(dir = outboxDir()): EmailAdapter {
  return {
    async send(msg) {
      await mkdir(dir, { recursive: true });
      // Time first so files sort in the order they were sent.
      const base = `${Date.now()}-${randomBytes(4).toString("hex")}`;
      // File bytes go next to the JSON, not inside it, so a 20 MB file stays a 20 MB file.
      const attachments: CapturedAttachment[] = [];
      for (const [index, attachment] of (msg.attachments ?? []).entries()) {
        const file = `${base}.attachment-${index + 1}`;
        await writeFile(path.join(/*turbopackIgnore: true*/ dir, file), attachment.content);
        attachments.push({
          filename: attachment.filename,
          contentType: attachment.contentType,
          size: attachment.content.length,
          ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
          file,
        });
      }
      const captured: CapturedEmail = { ...msg, attachments: attachments.length ? attachments : undefined, sentAt: new Date().toISOString() };
      await writeFile(path.join(/*turbopackIgnore: true*/ dir, `${base}.json`), JSON.stringify(captured, null, 2));
      // The file name stands in for a provider id, so a send can be found on disk.
      return { messageId: msg.messageId, providerId: base };
    },
    // No signature to check: capture is only used where /api/dev/inbound is allowed.
    parseInbound: parseDevInbound,
  };
}

/** A captured file: what was attached, with its bytes saved in `file` (next to the JSON). */
export type CapturedAttachment = { filename: string; contentType: string; size: number; contentId?: string; file: string };

/** One captured email as stored on disk. */
export type CapturedEmail = Omit<OutboundEmail, "attachments"> & { attachments?: CapturedAttachment[]; sentAt: string };

/** Read every captured email, oldest first. Used by tests and the dev tools. */
export async function readOutbox(dir = outboxDir()): Promise<CapturedEmail[]> {
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).sort();
  return Promise.all(files.map(async (f) => JSON.parse(await readFile(path.join(/*turbopackIgnore: true*/ dir, f), "utf8")) as CapturedEmail));
}

/** The bytes of a captured attachment. */
export async function readCapturedAttachment(attachment: CapturedAttachment, dir = outboxDir()): Promise<Buffer> {
  return readFile(path.join(/*turbopackIgnore: true*/ dir, path.basename(attachment.file)));
}
