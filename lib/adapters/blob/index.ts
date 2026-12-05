// Pick the blob store for this install.
//
// BLOB_DRIVER=local          -> files on disk (Docker, local dev)
// BLOB_READ_WRITE_TOKEN set  -> Vercel Blob (the Deploy button provides it)
// neither                    -> no store
// This matches the blob check on the status page (lib/services/system.ts).
//
// "None" is allowed (Rule 11): intake still works, raw .eml files and
// attachments are skipped, and the status page says so.

import "server-only";
import { createLocalBlobStore } from "./local";
import type { BlobStore } from "./types";
import { createVercelBlobStore } from "./vercel-blob";

export function getBlobStore(): BlobStore | null {
  if (process.env.BLOB_DRIVER === "local") return createLocalBlobStore();
  if (process.env.BLOB_READ_WRITE_TOKEN) return createVercelBlobStore();
  return null;
}
