// A small, safe Markdown-to-HTML renderer for knowledge base articles.
//
// Why not a library? Rule 13 (lean dependencies). KB articles need headings,
// lists, emphasis, code and links, which fits in under 150 readable lines.
//
// Why is it safe? Every piece of text is HTML-escaped BEFORE any Markdown is
// turned into tags, so raw HTML in an article is shown as text, never run.
// Links are allowed only for http(s), mailto and same-site paths, so a
// `javascript:` link can't sneak in.

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/** Only these link targets are allowed. Everything else renders as plain text. */
export function isSafeUrl(url: string): boolean {
  const trimmed = url.trim();
  if (/^(https?:|mailto:)/i.test(trimmed)) return true;
  // Same-site paths like /kb/123 or #section, but not protocol-relative //evil.com
  return /^\/(?!\/)/.test(trimmed) || trimmed.startsWith("#");
}

// Inline Markdown: `code`, **bold**, *italic*, [text](url).
// Input must already be escaped; we only add our own tags.
function renderInline(escaped: string): string {
  // Pull code spans out first so their contents aren't formatted.
  const codeSpans: string[] = [];
  let out = escaped.replace(/`([^`]+)`/g, (_m, code: string) => {
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });

  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, text: string, url: string) => {
    // The URL was escaped too; undo &amp; so query strings work, then re-check.
    const raw = url.replace(/&amp;/g, "&");
    if (!isSafeUrl(raw)) return text;
    const external = /^https?:/i.test(raw);
    const rel = external ? ' rel="noopener noreferrer nofollow" target="_blank"' : "";
    return `<a href="${escapeHtml(raw)}"${rel}>${text}</a>`;
  });

  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");

  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codeSpans[Number(i)]);
}

type ListKind = "ul" | "ol";

/** Turns Markdown text into safe HTML. */
export function renderMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const html: string[] = [];
  let paragraph: string[] = [];
  let list: { kind: ListKind; items: string[] } | null = null;
  let inCode = false;
  let code: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length) html.push(`<p>${renderInline(escapeHtml(paragraph.join(" ")))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list) {
      const items = list.items.map((item) => `<li>${renderInline(escapeHtml(item))}</li>`).join("");
      html.push(`<${list.kind}>${items}</${list.kind}>`);
    }
    list = null;
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (inCode) {
        html.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
        code = [];
        inCode = false;
      } else {
        flushParagraph();
        flushList();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);

    if (heading) {
      flushParagraph();
      flushList();
      // Article titles are the page's h1, so Markdown headings start at h2.
      const level = Math.min(heading[1].length + 1, 5);
      html.push(`<h${level}>${renderInline(escapeHtml(heading[2].trim()))}</h${level}>`);
    } else if (bullet || numbered) {
      flushParagraph();
      const kind: ListKind = bullet ? "ul" : "ol";
      if (list && list.kind !== kind) flushList();
      if (!list) list = { kind, items: [] };
      list.items.push((bullet ?? numbered)![1]);
    } else if (line.trim() === "") {
      flushParagraph();
      flushList();
    } else {
      flushList();
      paragraph.push(line.trim());
    }
  }

  // An unclosed code fence still renders its contents (escaped).
  if (inCode) html.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  flushParagraph();
  flushList();
  return html.join("\n");
}

/** Plain text version (for snippets and AI prompts): strips Markdown symbols. */
export function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#*`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
