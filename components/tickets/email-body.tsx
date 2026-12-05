"use client";

// One message body on the timeline.
//
// We show the plain text first, with the quoted history folded away, because
// that's what agents read. The formatted email is one click away. Its HTML
// was sanitized when it arrived (Rule 9) and is shown here in a sandboxed
// iframe as a second layer: no scripts can run (no "allow-scripts"), a
// Content-Security-Policy allows only pictures from the email itself and this
// app (so no tracking pixels), and links open in a new tab. Pictures from the
// web stay hidden until the agent clicks "Show images" on this message.

import { ChevronDown } from "lucide-react";
import { useCallback, useState } from "react";
import { ShowImagesBar, useRemoteImages } from "@/components/editor/show-images";
import { stripQuotedText } from "@/lib/email/quotes";
import { cn } from "@/lib/utils";
import { linkify } from "./linkify";

function srcDoc(html: string, csp: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>
    body{margin:0;padding:16px;font:14px/1.55 system-ui,sans-serif;color:#0b0c0e;background:#fff;word-wrap:break-word}
    img{max-width:100%;height:auto} img[data-remote-src]:not([src]){display:none} table{max-width:100%} blockquote{margin:0 0 0 .5em;padding-left:.75em;border-left:2px solid #d6dae1;color:#5d6470}
  </style></head><body>${html}</body></html>`;
}

/**
 * Plain text with its web links clickable. The links are React elements
 * built from linkify's pieces, so nothing in the email is parsed as HTML.
 */
function LinkedText({ text }: { text: string }) {
  return linkify(text).map((piece, i) =>
    piece.kind === "link" ? (
      <a
        key={i}
        href={piece.href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="break-all text-link underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {piece.text}
      </a>
    ) : (
      <span key={i}>{piece.text}</span>
    ),
  );
}

const TOGGLE =
  "press inline-flex min-h-11 items-center gap-1 rounded-md px-1 text-[0.78rem] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";

export function EmailBody({ text, html }: { text: string; html: string | null }) {
  const visible = stripQuotedText(text);
  const hasQuote = visible.trim() !== text.trim();
  const [showQuote, setShowQuote] = useState(false);
  const [showHtml, setShowHtml] = useState(false);
  const [height, setHeight] = useState(240);
  // Remote images are off until "Show images"; the CSP follows the same switch.
  const remote = useRemoteImages(html ?? "");

  // "allow-same-origin" (without "allow-scripts") lets us measure the
  // content to size the frame; the email itself still can't run code.
  const measure = useCallback((frame: HTMLIFrameElement | null) => {
    if (!frame) return;
    const fit = () => {
      const body = frame.contentDocument?.body;
      if (body) setHeight(Math.min(Math.max(body.scrollHeight + 4, 80), 1600));
    };
    frame.addEventListener("load", fit);
    fit();
  }, []);

  return (
    <div>
      {showHtml && html ? (
        <div className="grid gap-2">
          <ShowImagesBar count={remote.blockedCount} onShow={remote.show} />
          <iframe
            ref={measure}
            title="Formatted email"
            // allow-same-origin: we can measure the frame, and pictures from
            // this app load with the agent's sign-in. Still no scripts.
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            srcDoc={srcDoc(remote.html, remote.csp)}
            style={{ height }}
            className="w-full rounded-lg border bg-white"
          />
        </div>
      ) : (
        <div className="text-[0.9rem] leading-relaxed whitespace-pre-wrap break-words">
          <LinkedText text={showQuote ? text.trim() : visible} />
        </div>
      )}

      {(hasQuote || html) && (
        <div className="mt-1.5 flex flex-wrap gap-x-3">
          {hasQuote && !showHtml && (
            <button type="button" className={TOGGLE} aria-expanded={showQuote} onClick={() => setShowQuote((v) => !v)}>
              <ChevronDown aria-hidden className={cn("size-3.5", showQuote && "rotate-180")} />
              {showQuote ? "Hide quoted text" : "Show quoted text"}
            </button>
          )}
          {html && (
            <button type="button" className={TOGGLE} aria-expanded={showHtml} onClick={() => setShowHtml((v) => !v)}>
              {showHtml ? "Show plain text" : "Show formatted email"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
