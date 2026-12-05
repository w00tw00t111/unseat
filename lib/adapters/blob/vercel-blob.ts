// Vercel Blob store, used on Vercel.
//
// The store is private (the Deploy button creates it that way, see D35):
// raw emails and attachments may hold personal data, so nothing is reachable
// by a public URL. Reads go through the app, which checks permissions first.

import { BlobNotFoundError, del, get, head, put } from "@vercel/blob";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import type { BlobStore } from "./types";

/** How long a browser's upload token stays valid. */
const TOKEN_LIFETIME_MS = 10 * 60 * 1000;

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
    async head(key) {
      try {
        const result = await head(key);
        return { size: result.size, contentType: result.contentType };
      } catch (err) {
        if (err instanceof BlobNotFoundError) return null;
        throw err;
      }
    },
    directUpload: {
      async handleTokenRequest(request, body, { maxBytes, check }) {
        return handleUpload({
          request,
          body: body as HandleUploadBody,
          async onBeforeGenerateToken(pathname, clientPayload) {
            await check(pathname, clientPayload);
            return {
              maximumSizeInBytes: maxBytes,
              // The path is the one our server chose for this upload, exactly.
              addRandomSuffix: false,
              allowOverwrite: false,
              validUntil: Date.now() + TOKEN_LIFETIME_MS,
            };
          },
          // No onUploadCompleted: Vercel's callback can't reach local or
          // protected preview deployments. The browser tells us instead, and
          // we check the stored file with head() (lib/services/attachments.ts).
        });
      },
    },
  };
}
