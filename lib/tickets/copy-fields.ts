// Pure helpers for split and clone: which custom values a new ticket copies,
// the default subject, and the excerpt check. No database, so they are unit
// tested on their own (copy-fields.test.ts).

import type { ChainDef } from "@/lib/fields/chain";

type Values = Record<string, unknown>;
type FieldDef = Pick<ChainDef, "key" | "dependsOn" | "archived">;

/**
 * The keys to copy, with every dependent dropdown chain taken whole: ticking
 * Model also brings its Make and its Color. Copying a child without its
 * parent (or the other way round) could pair a Model with the wrong Make.
 */
export function expandChains(defs: FieldDef[], keys: string[]): string[] {
  const active = defs.filter((d) => !d.archived);
  const byKey = new Map(active.map((d) => [d.key, d]));
  const rootOf = (key: string): string => {
    let current = byKey.get(key);
    const seen = new Set<string>();
    while (current?.dependsOn && byKey.has(current.dependsOn) && !seen.has(current.key)) {
      seen.add(current.key);
      current = byKey.get(current.dependsOn);
    }
    return current?.key ?? key;
  };
  const roots = new Set(keys.filter((k) => byKey.has(k)).map(rootOf));
  return active.filter((d) => roots.has(rootOf(d.key))).map((d) => d.key);
}

/**
 * The custom values a new ticket starts with. `keys` undefined copies every
 * active field; archived and unknown fields are never copied, and empty
 * values are left out.
 */
export function copiedCustom(defs: FieldDef[], source: Values, keys?: string[]): Values {
  const active = defs.filter((d) => !d.archived).map((d) => d.key);
  const wanted = keys === undefined ? active : expandChains(defs, keys);
  const out: Values = {};
  for (const key of wanted) {
    const value = source[key];
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) continue;
    out[key] = value;
  }
  return out;
}

/** "Re: Fwd: [#123] VPN on new laptop" -> "VPN on new laptop". */
export function cleanSubject(subject: string): string {
  let s = subject.replace(/\[#\d+\]/g, " ").trim();
  // Strip any run of reply/forward prefixes, in any order and case.
  for (;;) {
    const next = s.replace(/^(re|fw|fwd|aw|sv|antw)\s*(\[\d+\])?\s*:\s*/i, "");
    if (next === s) break;
    s = next;
  }
  return s.replace(/\s+/g, " ").trim();
}

/**
 * The split dialog's starting subject: the cleaned subject, unless that is
 * just the original's subject again, then "Split from #123: <subject>".
 */
export function defaultSplitSubject(candidate: string | null, original: { number: number; subject: string }): string {
  const cleaned = candidate ? cleanSubject(candidate) : "";
  const originalClean = cleanSubject(original.subject);
  if (cleaned && cleaned.toLowerCase() !== originalClean.toLowerCase()) return cleaned.slice(0, 500);
  return `Split from #${original.number}: ${originalClean}`.slice(0, 500);
}

/** Collapse whitespace so a selection from the rendered page still matches the stored text. */
export function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Rule 9: an excerpt must be the requester's own words, a piece of the
 * message as stored. Whitespace may differ (line breaks in the page vs the
 * email); anything else, including text the AI rewrote, fails.
 */
export function isExcerptOf(excerpt: string, ...bodies: (string | null | undefined)[]): boolean {
  const needle = normalizeSpaces(excerpt);
  if (!needle) return false;
  return bodies.some((body) => typeof body === "string" && normalizeSpaces(body).includes(needle));
}

/**
 * Point pictures in copied HTML at the copies. A picture whose file wasn't
 * copied is dropped: it would show the original ticket's file, which people
 * who can see only the copy may not be allowed to open.
 */
export function rewriteImageIds(html: string, pairs: { sourceId: string; copyId: string }[]): string {
  const next = new Map(pairs.map((p) => [p.sourceId.toLowerCase(), p.copyId]));
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const match = /\/api\/attachments\/([0-9a-f-]{36})/i.exec(tag);
    if (!match) return tag;
    const copyId = next.get(match[1].toLowerCase());
    return copyId ? tag.replace(match[1], copyId) : "";
  });
}
