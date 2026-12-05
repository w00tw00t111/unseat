// Vercel Blob store, used on Vercel.
//
// The store is private (the Deploy button creates it that way, see D35):
// raw emails and attachments may hold personal data, so nothing is reachable
// by a public URL. Reads go through the app, which checks permissions first.

import { del, get, put } from "@vercel/blob";
import type { BlobStore } from "./types";

export function createVercelBlobStore(): BlobStore {
  return {
    async put(key, data, contentType) {
      // Keys we generate are already unique, so no random suffix is needed and
      // the stored key stays exactly what the database records.
      const result = await put(key, data, { access: "private", contentType, addRandomSuffix: false });
      return { url: result.url };
    },
    async get(key) {
      const result = await get(key, { access: "private" });
      if (!result || result.statusCode !== 200) throw new Error(`Blob not found: ${key}`);
      return result.stream;
    },
    async delete(key) {
      await del(key);
    },
  };
}
