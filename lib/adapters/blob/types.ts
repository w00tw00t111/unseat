// The file storage contract.
//
// Raw .eml files and attachments go through this interface. Vercel Blob on
// Vercel, local disk in Docker, Azure Blob in v1.5. If no store is configured
// the app still runs; it just skips storing files and says so on the status page.

export interface BlobStore {
  put(key: string, data: Buffer | ReadableStream, contentType: string): Promise<{ url: string }>;
  get(key: string): Promise<ReadableStream>;
  delete(key: string): Promise<void>;
}
