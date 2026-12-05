// The editor's side of uploading files: what it hands to the upload API and
// how it checks a file before sending it anywhere.
//
// The early check uses the same rules the server applies
// (lib/attachments/rules.ts), so the agent hears "too big" or "can't send
// this kind of file" at once instead of after an upload. The server still
// checks everything again.

import { formatBytes, isBlockedFile, MAX_FILE_BYTES, MAX_MESSAGE_BYTES } from "@/lib/attachments/rules";
import { uploadAttachmentFile, type AttachmentDto, type UploadMode } from "@/lib/attachments/upload-client";

/** What the upload API returns for a stored file. */
export type UploadedAttachment = AttachmentDto;
export type { UploadMode };

export type UploadInput = {
  ticketNumber: number;
  file: File;
  /** 0..1 as the file goes up. */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
};

/** Uploads one file for a ticket. Throws an Error whose message can be shown to the agent. */
export type UploadFn = (input: UploadInput) => Promise<UploadedAttachment>;

/**
 * The app's upload client for this install's storage (`mode` comes from the
 * server: straight to Vercel Blob, a POST to our route, or no storage).
 */
export function appUpload(mode: UploadMode): UploadFn {
  return ({ ticketNumber, file, onProgress, signal }) =>
    uploadAttachmentFile({ ticketNumber, file, mode, signal, onProgress: onProgress && ((percentage) => onProgress(percentage / 100)) });
}

/** Images the editor shows inline. SVG is never one of them (it can carry script). */
export function isInlineImage(file: { type: string }): boolean {
  return /^image\/(png|jpeg|gif|webp)$/i.test(file.type);
}

/**
 * Why this file can't be attached, or null if it can. `bytesSoFar` is the
 * size of everything already on the message.
 */
export function fileProblem(file: { name: string; type: string; size: number }, bytesSoFar: number): string | null {
  const name = file.name || "This file";
  if (isBlockedFile({ filename: file.name, contentType: file.type || "application/octet-stream" }))
    return `${name} can run code when opened, so it can't be sent.`;
  if (file.size > MAX_FILE_BYTES) return `${name} is ${formatBytes(file.size)}. Files can be up to ${formatBytes(MAX_FILE_BYTES)}.`;
  if (bytesSoFar + file.size > MAX_MESSAGE_BYTES)
    return `Adding ${name} would take this message past ${formatBytes(MAX_MESSAGE_BYTES)}, the most one message can carry.`;
  return null;
}

/**
 * Turns an image from pasted HTML (a data: URL or a web address) into a File
 * the upload API takes. Web images often can't be read from another site
 * (the browser blocks it); then this returns null and the image is dropped.
 */
export async function imageSourceToFile(src: string, signal?: AbortSignal): Promise<File | null> {
  try {
    // Same-site files (another ticket's image) need the staff cookie; other sites get no referrer.
    const response = await fetch(src, { signal, referrerPolicy: "no-referrer" });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!isInlineImage(blob)) return null;
    const extension = blob.type.split("/")[1].replace("jpeg", "jpg");
    return new File([blob], `pasted-image.${extension}`, { type: blob.type });
  } catch {
    return null;
  }
}
