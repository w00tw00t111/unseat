// The response headers for serving a file. Kept apart from the route so the
// rules can be unit tested.
//
// Files come from strangers by email, so the browser must never run them:
// - Only png, jpeg, gif and webp display in the page; everything else
//   (SVG included, since it can carry script) is a download.
// - nosniff stops the browser guessing a "better" type than the one we send.
// - CSP sandbox means that even a file opened directly gets no scripts,
//   forms or same-origin access.

import { isDisplayableImage } from "@/lib/attachments/rules";

/** A Content-Disposition value that survives any filename (RFC 6266 / 5987). */
export function contentDisposition(kind: "inline" | "attachment", filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function downloadHeaders(file: { filename: string; contentType: string }): Headers {
  const displayable = isDisplayableImage(file);
  return new Headers({
    // A displayable image keeps its type; anything else is sent as it was stored,
    // but always as a download.
    "Content-Type": file.contentType || "application/octet-stream",
    "Content-Disposition": contentDisposition(displayable ? "inline" : "attachment", file.filename),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox",
    // Signed-in staff only, so never in a shared cache.
    "Cache-Control": "private, max-age=300",
  });
}
