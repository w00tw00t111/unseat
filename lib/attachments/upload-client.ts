// Uploads one file for a reply or note, from the browser. The editor calls
// this and gets back the attachment to insert or show as a chip; it doesn't
// need to know where files are stored.
//
// `mode` comes from the server (uploadMode() in lib/services/attachments.ts,
// passed down by the ticket page):
// - "direct": straight to Vercel Blob with a one-off token, so files above
//   Vercel's 4.5 MB request limit work. Three calls: reserve, upload, confirm.
// - "post":   one POST through our server (local disk, Docker).
// - "none":   no file storage; refuse with a clear message.
//
// The server checks everything again; the early checks here only save a
// pointless upload.

import type { AttachmentDto, UploadMode } from "@/lib/services/attachments";
import { MAX_FILE_BYTES, formatBytes, isBlockedFile } from "./rules";

export type { AttachmentDto, UploadMode };

const UPLOAD_URL = "/api/attachments/upload";

/** A failed upload, with a sentence fit to show the agent. */
export class UploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadError";
  }
}

export type UploadOptions = {
  ticketNumber: number;
  file: File;
  mode: UploadMode;
  /** 0 to 100, as the file goes up. */
  onProgress?: (percentage: number) => void;
  signal?: AbortSignal;
};

/** The server's error sentence, or a fallback. */
async function errorFrom(response: Response): Promise<UploadError> {
  const body = (await response.json().catch(() => null)) as { message?: string; issues?: Record<string, string> } | null;
  const issue = body?.issues ? Object.values(body.issues)[0] : undefined;
  return new UploadError(issue ?? body?.message ?? `Upload failed (${response.status}). Try again.`);
}

async function postJson<T>(body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(UPLOAD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw await errorFrom(response);
  return (await response.json()) as T;
}

async function uploadDirect({ ticketNumber, file, onProgress, signal }: UploadOptions): Promise<AttachmentDto> {
  const { id, pathname } = await postJson<{ id: string; pathname: string }>(
    { type: "start", ticketNumber, filename: file.name, contentType: file.type, size: file.size },
    signal,
  );
  // Loaded only on installs that use it.
  const { upload } = await import("@vercel/blob/client");
  try {
    await upload(pathname, file, {
      access: "private",
      handleUploadUrl: UPLOAD_URL,
      clientPayload: id,
      contentType: file.type || undefined,
      multipart: file.size > 4 * 1024 * 1024,
      abortSignal: signal,
      onUploadProgress: ({ percentage }) => onProgress?.(percentage),
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new UploadError(`"${file.name}" didn't upload. Try again.`);
  }
  return postJson<AttachmentDto>({ type: "complete", id }, signal);
}

/** One POST; XMLHttpRequest because fetch can't report upload progress. */
function uploadPost({ ticketNumber, file, onProgress, signal }: UploadOptions): Promise<AttachmentDto> {
  const form = new FormData();
  form.set("ticketNumber", String(ticketNumber));
  form.set("file", file);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", UPLOAD_URL);
    xhr.responseType = "text";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      const response = new Response(xhr.responseText, { status: xhr.status });
      if (xhr.status >= 200 && xhr.status < 300) response.json().then(resolve, reject);
      else errorFrom(response).then(reject, reject);
    };
    xhr.onerror = () => reject(new UploadError(`"${file.name}" didn't upload. Check your connection and try again.`));
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}

export async function uploadAttachmentFile(options: UploadOptions): Promise<AttachmentDto> {
  const { file, mode } = options;
  if (mode === "none") throw new UploadError("File storage isn't set up, so files can't be attached. See Settings → Status.");
  if (isBlockedFile({ filename: file.name, contentType: file.type })) {
    throw new UploadError(`"${file.name}" can't be attached: files of this kind can run code.`);
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new UploadError(`"${file.name}" is ${formatBytes(file.size)}. Files can be up to ${formatBytes(MAX_FILE_BYTES)}.`);
  }
  return mode === "direct" ? uploadDirect(options) : uploadPost(options);
}
