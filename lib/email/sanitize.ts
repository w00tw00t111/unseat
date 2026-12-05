// Clean email HTML before it is stored or shown (Rule 9).
//
// Received HTML is written by strangers. We keep a short allowlist of
// formatting tags and drop everything else: scripts, forms, iframes, event
// handlers and styles. Images get special care:
//   - cid: images (pictures carried inside the email) point at the stored
//     attachment instead: /api/attachments/<id>.
//   - Remote images are often tracking pixels that tell the sender you opened
//     the mail, so they never load on their own. Their address is kept in
//     data-remote-src, and the ticket view swaps it in only after an agent
//     clicks "Show images" on that message.
//   - data: images (inside the HTML itself) are kept, up to the file size cap.
//
// Agents' rich replies go through the same allowlist, with one image rule:
// only our own attachment URLs.
//
// This is the first of two layers. The ticket view also renders the result in
// a sandboxed iframe that cannot run scripts.

import sanitizeHtml from "sanitize-html";
import { MAX_FILE_BYTES } from "@/lib/attachments/rules";

const ALLOWED_TAGS = [
  "p", "br", "div", "span", "b", "strong", "i", "em", "u", "s", "small", "sub", "sup",
  "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "code", "hr",
  "ul", "ol", "li", "dl", "dt", "dd",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
  "a", "img",
];

/** Where every stored file is served from (one URL per file). */
export const attachmentUrl = (id: string) => `/api/attachments/${id}`;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Our attachment URL, relative or with any host (pasted from an open tab). */
const OWN_ATTACHMENT = new RegExp(`^(?:https?://[^/]+)?/api/attachments/(${UUID})$`, "i");

/** A data: image of a kind browsers show safely, no bigger than an attachment may be. */
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_DATA_URI_LENGTH = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 100;

/** "<Image001@01D9.ABC>" or "cid:Image001@01D9.ABC" -> "image001@01d9.abc", for matching. */
export function normalizeContentId(value: string): string {
  return value.trim().replace(/^cid:/i, "").replace(/^<|>$/g, "").trim().toLowerCase();
}

function isRemoteImage(src: string): boolean {
  if (src.length > 2048) return false;
  try {
    const url = new URL(src);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** What to do with one <img src>: a new src, a hidden remote address, or nothing (dropped). */
type ImageDecision = { src?: string; remoteSrc?: string };

function buildOptions(decideImage: (src: string) => ImageDecision, allowRemote: boolean): sanitizeHtml.IOptions {
  return {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      // target and rel are set by transformTags below, never taken from the HTML.
      a: ["href", "title", "target", "rel"],
      img: ["src", "alt", "width", "height", ...(allowRemote ? ["data-remote-src"] : [])],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    // Image src is decided by decideImage; only data: and our relative URLs reach this check.
    allowedSchemesByTag: { img: ["data"] },
    allowProtocolRelative: false,
    // Drop the content of these entirely, not just the tags.
    nonTextTags: ["script", "style", "textarea", "noscript", "title", "head"],
    // An image we couldn't place leaves nothing behind rather than a blank gap.
    exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src && !frame.attribs["data-remote-src"],
    transformTags: {
      // Links open outside the app and leak nothing about where they came from.
      a: sanitizeHtml.simpleTransform("a", { target: "_blank", rel: "noopener noreferrer nofollow" }),
      img: (tagName, attribs) => {
        const { src: original = "", ...rest } = attribs;
        delete rest["data-remote-src"]; // only ever set by us, below
        const decision = decideImage(original.trim());
        const next: Record<string, string> = { ...rest };
        if (decision.src) next.src = decision.src;
        if (decision.remoteSrc) next["data-remote-src"] = decision.remoteSrc;
        return { tagName, attribs: next };
      },
    },
  };
}

export type SanitizeEmailOptions = {
  /** Content-ID (normalized with normalizeContentId) -> stored attachment id. */
  cidMap?: Map<string, string>;
};

/**
 * Clean received email HTML. Returns null when nothing is left.
 * See the top of this file for how images are treated.
 */
export function sanitizeEmailHtml(html: string | null | undefined, options: SanitizeEmailOptions = {}): string | null {
  if (!html) return null;
  const cidMap = options.cidMap ?? new Map<string, string>();
  const decide = (src: string): ImageDecision => {
    if (/^cid:/i.test(src)) {
      const id = cidMap.get(normalizeContentId(src));
      return id ? { src: attachmentUrl(id) } : {};
    }
    if (isRemoteImage(src)) return { remoteSrc: src };
    if (src.length <= MAX_DATA_URI_LENGTH && DATA_IMAGE.test(src)) return { src };
    // Anything else, including relative URLs: a stranger's email can't point
    // at files inside the app.
    return {};
  };
  const clean = sanitizeHtml(html, buildOptions(decide, true)).trim();
  return clean || null;
}

/** The Content-IDs a received email's HTML uses (normalized), to tell inline images from attachments. */
export function referencedContentIds(html: string | null | undefined): Set<string> {
  const ids = new Set<string>();
  if (!html) return ids;
  for (const match of html.matchAll(/src\s*=\s*["']?\s*cid:([^"'\s>]+)/gi)) ids.add(normalizeContentId(match[1]));
  return ids;
}

/**
 * Clean an agent's rich reply (from the reply editor). Same allowlist as
 * received mail; images must be files uploaded to this app, shown by their
 * attachment URL. Returns the cleaned HTML (null when empty) and the ids of
 * the images it shows, in order, without repeats.
 */
export function sanitizeAgentHtml(html: string): { html: string | null; imageIds: string[] } {
  const imageIds: string[] = [];
  const decide = (src: string): ImageDecision => {
    const match = OWN_ATTACHMENT.exec(src);
    if (!match) return {};
    const id = match[1].toLowerCase();
    if (!imageIds.includes(id)) imageIds.push(id);
    return { src: attachmentUrl(id) };
  };
  const clean = sanitizeHtml(html, buildOptions(decide, false)).trim();
  return { html: clean || null, imageIds };
}

/**
 * Plain text from HTML, for emails that arrive with no text part and for the
 * text version of agents' rich replies. The text body is what agents search,
 * what the AI reads, and what the timeline falls back to.
 */
export function htmlToText(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    // Each <li> already starts its own line; ending one adds nothing.
    .replace(/<\/(p|div|tr|h[1-6]|blockquote|pre|ul|ol)>/gi, "\n");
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
