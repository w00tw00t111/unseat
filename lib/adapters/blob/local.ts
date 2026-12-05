// Local-disk blob store for Docker and local development.
//
// Files go under `.data/blob` in the working folder (or BLOB_LOCAL_DIR,
// relative or absolute). In Docker, mount that folder
// as a volume so raw emails and attachments survive a container restart.

import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { BlobStore } from "./types";

/** Resolve a key inside the root folder, refusing anything that escapes it ("../"). */
export function safeBlobPath(root: string, key: string): string {
  const resolvedRoot = path.resolve(/*turbopackIgnore: true*/ root);
  const full = path.resolve(/*turbopackIgnore: true*/ resolvedRoot, key);
  if (!full.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Invalid blob key: ${key}`);
  }
  return full;
}

async function toBuffer(data: Buffer | ReadableStream): Promise<Buffer> {
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(await new Response(data).arrayBuffer());
}

/**
 * The blob folder, resolved from process.cwd() at runtime. The ignore comment
 * stops the bundler treating it as a build-time path (which would copy the
 * whole project into the standalone server folder).
 */
export function localBlobRoot(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), process.env.BLOB_LOCAL_DIR || ".data/blob");
}

export function createLocalBlobStore(root = localBlobRoot()): BlobStore {
  return {
    async put(key, data, contentType) {
      void contentType; // the key's extension is enough for local files
      const file = safeBlobPath(root, key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, await toBuffer(data));
      return { url: `local:${key}` };
    },
    async get(key) {
      const file = safeBlobPath(root, key);
      return Readable.toWeb(createReadStream(file)) as ReadableStream;
    },
    async delete(key) {
      await rm(safeBlobPath(root, key), { force: true });
    },
    async head(key) {
      try {
        const info = await stat(safeBlobPath(root, key));
        // Local files don't keep their type; the database row has it.
        return info.isFile() ? { size: info.size, contentType: "application/octet-stream" } : null;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },
  };
}
