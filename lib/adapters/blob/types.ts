// The file storage contract.
//
// Raw .eml files and attachments go through this interface. Vercel Blob on
// Vercel, local disk in Docker, Azure Blob in v1.5. If no store is configured
// the app still runs; it just skips storing files and says so on the status page.

/** What a stored file is, as the store itself reports it. */
export type BlobInfo = { size: number; contentType: string };

/**
 * Lets the browser upload a file straight to the store instead of through our
 * server, so large files avoid the platform's request size limit (4.5 MB on
 * Vercel). Only stores that support it have one; the rest take a plain POST.
 */
export interface DirectUpload {
  /**
   * Answers the browser's request for an upload token. `check` runs first and
   * throws to refuse (wrong path, wrong person); the token then only allows
   * that exact path, up to `maxBytes`, for a few minutes.
   */
  handleTokenRequest(
    request: Request,
    body: unknown,
    options: { maxBytes: number; check: (pathname: string, clientPayload: string | null) => Promise<void> },
  ): Promise<object>;
}

export interface BlobStore {
  put(key: string, data: Buffer | ReadableStream, contentType: string): Promise<{ url: string }>;
  get(key: string): Promise<ReadableStream>;
  delete(key: string): Promise<void>;
  /** Size and type of a stored file, or null when there's no file at that key. */
  head(key: string): Promise<BlobInfo | null>;
  directUpload?: DirectUpload;
}
