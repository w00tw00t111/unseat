// Clean inbound email HTML before it is stored or shown (Rule 9).
//
// Email HTML is written by strangers. We keep a short allowlist of formatting
// tags and drop everything else: scripts, forms, iframes, event handlers,
// styles and remote images (remote images are often tracking pixels that tell
// the sender you opened the mail). Inline images that arrive inside the email
// itself (data: URIs) are kept.
//
// This is the first of two layers. The ticket view also renders the result in
// a sandboxed iframe that cannot run scripts.

import sanitizeHtml from "sanitize-html";

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    "p", "br", "div", "span", "b", "strong", "i", "em", "u", "s", "small", "sub", "sup",
    "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "code", "hr",
    "ul", "ol", "li", "dl", "dt", "dd",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
    "a", "img",
  ],
  allowedAttributes: {
    // target and rel are set by transformTags below, never taken from the email.
    a: ["href", "title", "target", "rel"],
    img: ["src", "alt", "width", "height"],
    td: ["colspan", "rowspan"],
    th: ["colspan", "rowspan"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { img: ["data"] },
  allowProtocolRelative: false,
  // Drop the content of these entirely, not just the tags.
  nonTextTags: ["script", "style", "textarea", "noscript", "title", "head"],
  // A remote image loses its src above; drop the empty <img> it leaves behind
  // rather than show a blank gap.
  exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
  transformTags: {
    // Links open outside the app and leak nothing about where they came from.
    a: sanitizeHtml.simpleTransform("a", { target: "_blank", rel: "noopener noreferrer nofollow" }),
  },
};

export function sanitizeEmailHtml(html: string | null | undefined): string | null {
  if (!html) return null;
  const clean = sanitizeHtml(html, OPTIONS).trim();
  return clean || null;
}

/**
 * Plain text from HTML, for emails that arrive with no text part. The text
 * body is what agents search, what the AI reads, and what the timeline falls
 * back to.
 */
export function htmlToText(html: string): string {
  const withBreaks = html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n");
  const stripped = sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {}, nonTextTags: ["script", "style", "head", "title"] });
  return stripped
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
