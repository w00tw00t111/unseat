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
      const file = `${Date.now()}-${randomBytes(4).toString("hex")}.json`;
      await writeFile(path.join(/*turbopackIgnore: true*/ dir, file), JSON.stringify({ ...msg, sentAt: new Date().toISOString() }, null, 2));
      // The file name stands in for a provider id, so a send can be found on disk.
      return { messageId: msg.messageId, providerId: file.replace(/\.json$/, "") };
    },
    // No signature to check: capture is only used where /api/dev/inbound is allowed.
    parseInbound: parseDevInbound,
  };
}

/** Read every captured email, oldest first. Used by tests and the dev tools. */
export async function readOutbox(dir = outboxDir()): Promise<(OutboundEmail & { sentAt: string })[]> {
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).sort();
  return Promise.all(files.map(async (f) => JSON.parse(await readFile(path.join(/*turbopackIgnore: true*/ dir, f), "utf8")) as OutboundEmail & { sentAt: string }));
}
