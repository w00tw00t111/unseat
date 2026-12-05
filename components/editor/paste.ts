// Cleans HTML pasted into the reply editor, before the editor reads it.
//
// Word, Outlook, Google Docs and web pages all paste very different HTML for
// the same bold word or bulleted list: Office XML tags, conditional comments,
// inline styles instead of <strong>, Word's fake lists made of paragraphs.
// This turns all of them into the small set the editor (and the reply
// sanitizer on the server) knows: paragraphs, line breaks, bold, italic,
// underline, lists, quotes, code, links and images.
//
// The editor still drops anything outside that set afterwards; this step is
// what keeps the meaning (a styled span becomes bold, a Word list becomes a
// list) instead of losing it.
//
// It runs in the browser only (it needs DOMParser). Images keep their source
// here; the editor then uploads web and data: images and drops the rest.

const DROP_WHOLE = "script, style, meta, link, title, head, xml, iframe, object, embed, form, input, button, select, textarea, svg, noscript";
const KEEP_TAGS = new Set(["P", "BR", "STRONG", "EM", "U", "UL", "OL", "LI", "BLOCKQUOTE", "CODE", "PRE", "A", "IMG"]);
const MONOSPACE = /\b(courier|consolas|monaco|menlo|monospace)\b/i;

export function normalisePastedHtml(html: string, parser: DOMParser = new DOMParser()): string {
  const doc = parser.parseFromString(stripOfficeMarkup(html), "text/html");
  const body = doc.body;

  body.querySelectorAll(DROP_WHOLE).forEach((el) => el.remove());
  unwrapGoogleDocsWrapper(body);
  convertWordLists(doc, body);
  convertTables(doc, body);
  convertHeadings(doc, body);
  convertStyledText(doc, body);
  cleanElements(body);
  dropEmptyParagraphs(body);

  return body.innerHTML.trim();
}

/** Office's XML islands and conditional comments, removed as text before parsing. */
function stripOfficeMarkup(html: string): string {
  return (
    html
      // <!--[if gte mso 9]> ... <![endif]--> and every other comment.
      .replace(/<!--[\s\S]*?-->/g, "")
      // <![if !supportLists]> and <![endif]> markers (the content between stays).
      .replace(/<!\[(?:if [^\]]*|endif)\]>/gi, "")
      // <o:p>, <w:WordDocument>, <v:shape>: namespaced Office tags.
      .replace(/<\/?[a-z]+:[a-z][^>]*>/gi, "")
  );
}

/** Google Docs wraps the whole paste in <b style="font-weight:normal" id="docs-internal-guid-…">. */
function unwrapGoogleDocsWrapper(root: HTMLElement) {
  root.querySelectorAll('b[id^="docs-internal-guid"]').forEach((b) => unwrap(b));
}

/**
 * Word writes a list as paragraphs with `mso-list: l0 level1 lfo1` in their
 * style and the bullet or number as text in a span marked `mso-list:Ignore`.
 * Consecutive ones become a real <ul> or <ol>, nested by their level.
 */
function convertWordLists(doc: Document, root: HTMLElement) {
  const isListPara = (el: Element | null): el is HTMLElement =>
    !!el && el.tagName === "P" && (/mso-list:\s*l\d/i.test(el.getAttribute("style") ?? "") || /MsoListParagraph/i.test(el.className));

  for (const first of Array.from(root.querySelectorAll("p"))) {
    if (!first.isConnected || !isListPara(first) || isListPara(first.previousElementSibling)) continue;

    // Collect the run of list paragraphs that starts here.
    const run: HTMLElement[] = [];
    for (let el: Element | null = first; isListPara(el); el = el.nextElementSibling) run.push(el);

    const top = doc.createElement("ul");
    first.before(top);
    // stack[i] is the open list at level i + 1.
    const stack: HTMLElement[] = [top];
    run.forEach((para, index) => {
      const level = Number(/level(\d+)/i.exec(para.getAttribute("style") ?? "")?.[1] ?? 1);
      const marker = takeListMarker(para);
      while (stack.length < level) {
        const parent = stack[stack.length - 1];
        const nested = doc.createElement("ul");
        (parent.lastElementChild ?? parent.appendChild(doc.createElement("li"))).appendChild(nested);
        stack.push(nested);
      }
      stack.length = Math.max(1, Math.min(stack.length, level));
      const list = stack[stack.length - 1];
      // The first item at each level decides bullets or numbers.
      if (list.children.length === 0 && /^\(?[0-9a-z]{1,3}[.)]$/i.test(marker)) {
        const ol = doc.createElement("ol");
        list.replaceWith(ol);
        stack[stack.length - 1] = ol;
        if (index === 0) stack[0] = ol;
      }
      const li = doc.createElement("li");
      while (para.firstChild) li.appendChild(para.firstChild);
      stack[stack.length - 1].appendChild(li);
      para.remove();
    });
  }
}

/** Removes Word's bullet or number span from a list paragraph and returns its text. */
function takeListMarker(para: HTMLElement): string {
  const marker = Array.from(para.querySelectorAll("span")).find((s) => /mso-list:\s*ignore/i.test(s.getAttribute("style") ?? ""));
  if (!marker) return "";
  const text = (marker.textContent ?? "").replace(/ /g, " ").trim();
  marker.remove();
  return text;
}

/** Tables aren't in the editor: each row becomes one paragraph, cells separated by " · ". */
function convertTables(doc: Document, root: HTMLElement) {
  for (const table of Array.from(root.querySelectorAll("table"))) {
    if (!table.isConnected) continue;
    const rows = Array.from(table.querySelectorAll("tr")).map((tr) =>
      Array.from(tr.querySelectorAll("td, th"))
        .map((cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .join(" · "),
    );
    const fragment = doc.createDocumentFragment();
    for (const text of rows.filter(Boolean)) {
      const p = doc.createElement("p");
      p.textContent = text;
      fragment.appendChild(p);
    }
    table.replaceWith(fragment);
  }
}

/** Headings aren't in the editor: they become a bold paragraph, so the emphasis stays. */
function convertHeadings(doc: Document, root: HTMLElement) {
  root.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((h) => {
    const p = doc.createElement("p");
    const strong = doc.createElement("strong");
    while (h.firstChild) strong.appendChild(h.firstChild);
    p.appendChild(strong);
    h.replaceWith(p);
  });
}

/**
 * Inline styles that mean something become tags, before the styles are
 * removed: font-weight → <strong>, font-style → <em>, underline → <u>, a
 * monospace font → <code>. Old tags (<b>, <i>, <tt>) get their modern names.
 */
function convertStyledText(doc: Document, root: HTMLElement) {
  const rename = (selector: string, tag: string) =>
    root.querySelectorAll(selector).forEach((el) => {
      const next = doc.createElement(tag);
      while (el.firstChild) next.appendChild(el.firstChild);
      el.replaceWith(next);
    });
  rename("b", "strong");
  rename("i, cite, dfn, var", "em");
  rename("ins", "u");
  rename("tt, kbd, samp", "code");

  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[style]"))) {
    const style = el.getAttribute("style") ?? "";
    const weight = /font-weight:\s*(bold|bolder|[6-9]00)/i.test(style);
    const notBold = /font-weight:\s*(normal|[1-4]00)/i.test(style);
    const italic = /font-style:\s*italic/i.test(style);
    const underline = /text-decoration[^;]*underline/i.test(style);
    const mono = /font-family:[^;]*/i.exec(style)?.[0].match(MONOSPACE) && !el.closest("pre");

    // A <strong> styled back to normal weight (Docs does this) is plain text.
    if (notBold && el.tagName === "STRONG") {
      unwrap(el);
      continue;
    }
    const wraps = [weight && "strong", italic && "em", underline && "u", mono && "code"].filter(Boolean) as string[];
    for (const tag of wraps) {
      if (el.tagName === tag.toUpperCase() || el.closest(tag)) continue;
      const wrap = doc.createElement(tag);
      while (el.firstChild) wrap.appendChild(el.firstChild);
      el.appendChild(wrap);
    }
  }
}

/** Keeps only the editor's tags and their few safe attributes; everything else is unwrapped. */
function cleanElements(root: HTMLElement) {
  // Deepest first, so unwrapping a parent never skips its children.
  const all = Array.from(root.querySelectorAll("*")).reverse();
  for (const el of all) {
    if (el.tagName === "DIV" || el.tagName === "SECTION" || el.tagName === "ARTICLE") {
      // A block wrapper becomes a paragraph if it only holds inline content.
      if (!el.querySelector("p, ul, ol, blockquote, pre, div, li")) renameTo(el, "p");
      else unwrap(el);
      continue;
    }
    if (!KEEP_TAGS.has(el.tagName)) {
      unwrap(el);
      continue;
    }
    if (el.tagName === "A") {
      const href = (el.getAttribute("href") ?? "").trim();
      if (!/^(https?:|mailto:)/i.test(href)) {
        unwrap(el);
        continue;
      }
      stripAttributes(el, ["href"]);
      continue;
    }
    if (el.tagName === "IMG") {
      const src = (el.getAttribute("src") ?? "").trim();
      // file:// (Word's local copy) and cid: can't be loaded from the browser.
      if (!/^(https?:|data:image\/)/i.test(src)) {
        el.remove();
        continue;
      }
      stripAttributes(el, ["src", "alt"]);
      continue;
    }
    stripAttributes(el, []);
  }
}

/** Word's spacer paragraphs (&nbsp; only) would leave big gaps in a reply. */
function dropEmptyParagraphs(root: HTMLElement) {
  root.querySelectorAll("p").forEach((p) => {
    if (!p.querySelector("img, br") && !(p.textContent ?? "").replace(/[\s ]/g, "")) p.remove();
  });
}

function unwrap(el: Element) {
  el.replaceWith(...Array.from(el.childNodes));
}

function renameTo(el: Element, tag: string) {
  const next = el.ownerDocument.createElement(tag);
  while (el.firstChild) next.appendChild(el.firstChild);
  el.replaceWith(next);
}

function stripAttributes(el: Element, keep: string[]) {
  for (const attr of Array.from(el.attributes)) if (!keep.includes(attr.name)) el.removeAttribute(attr.name);
}
