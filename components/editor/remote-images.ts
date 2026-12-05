// Remote images in received mail stay hidden until an agent asks for them.
//
// Why: an image loaded from the sender's server tells them the email was
// opened, when and from where (a tracking pixel). The sanitizer keeps each
// remote address as data-remote-src with no src, so nothing loads. "Show
// images" on one message swaps them back for that message only.
//
// The HTML here was already sanitized on the server, so its attributes are
// in one predictable form (double quotes, escaped), which is what these
// small string functions rely on.

const REMOTE_IMG = /<img\b([^>]*?)\sdata-remote-src="([^"]*)"([^>]*)>/gi;

/** How many images in this message are waiting for "Show images". */
export function countRemoteImages(html: string): number {
  return Array.from(html.matchAll(REMOTE_IMG)).filter(([, , src]) => isWebAddress(src)).length;
}

/** The same HTML with its remote images switched on (web addresses only). */
export function withRemoteImages(html: string): string {
  return html.replace(REMOTE_IMG, (whole, before: string, src: string, after: string) =>
    isWebAddress(src) ? `<img${before} src="${src}"${after}>` : whole,
  );
}

/**
 * The Content-Security-Policy for the sandboxed frame a message is shown in.
 * Images may come from the message itself (data:) and from this app (inline
 * attachments at /api/attachments/…); other sites only after "Show images".
 * Nothing else may load: no scripts, frames, fonts or requests.
 */
export function messageFrameCsp(showRemote: boolean): string {
  return `default-src 'none'; img-src data: 'self'${showRemote ? " https:" : ""}; style-src 'unsafe-inline'`;
}

function isWebAddress(src: string): boolean {
  // &amp; etc. stay escaped inside the attribute; only the scheme matters here.
  return /^https:\/\//i.test(src.trim());
}
