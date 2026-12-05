// Find web links in plain text so the timeline can show them as links.
//
// Message bodies are untrusted (Rule 9), so this only splits text into
// pieces; the component turns "link" pieces into <a> elements with React,
// never through innerHTML. Only http and https links count: "javascript:",
// "data:" and friends stay plain text.

export type TextPiece = { kind: "text"; text: string } | { kind: "link"; text: string; href: string };

// A run of non-space characters starting with http:// or https://.
const URL_START = /https?:\/\/[^\s<>"']+/gi;

/** Punctuation that usually ends a sentence rather than a URL. */
const TRAILING = /[.,;:!?'"*]+$/;

/**
 * Trim what doesn't belong to the URL: sentence punctuation, and closing
 * brackets that have no opening partner inside the URL (so "(see https://x.example/a)"
 * drops the ")", but "https://en.wikipedia.example/wiki/Foo_(bar)" keeps it).
 */
function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const before = url;
    url = url.replace(TRAILING, "");
    for (const [open, close] of [["(", ")"], ["[", "]"]] as const) {
      if (url.endsWith(close) && url.split(close).length > url.split(open).length) url = url.slice(0, -1);
    }
    if (url === before) return url;
  }
}

function isWebUrl(candidate: string): boolean {
  try {
    const url = new URL(candidate);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.length > 0;
  } catch {
    return false;
  }
}

export function linkify(text: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_START)) {
    const start = match.index;
    const url = trimUrl(match[0]);
    // Must start a word: "xhttps://..." is not a link.
    const gluedToWord = start > 0 && /[\w/]/.test(text[start - 1]);
    if (gluedToWord || !isWebUrl(url)) continue;
    if (start > last) pieces.push({ kind: "text", text: text.slice(last, start) });
    pieces.push({ kind: "link", text: url, href: url });
    last = start + url.length;
  }
  if (last < text.length) pieces.push({ kind: "text", text: text.slice(last) });
  return pieces;
}
