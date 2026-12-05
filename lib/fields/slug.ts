// Field keys: an immutable slug made from the label when a field is created.
//
// The key is what's stored in the `custom` jsonb, used in filters, reports,
// workflow conditions and {{custom.key}} placeholders. Renaming the label
// later never changes the key, so none of those break.

/** "Affected app" -> "affected_app". Must match the database check: ^[a-z][a-z0-9_]*$ */
export function slugifyFieldKey(label: string): string {
  const slug = label
    .normalize("NFKD")
    .replace(/\p{M}/gu, "") // drop accents (combining marks after NFKD): é -> e
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50)
    .replace(/_+$/g, "");
  if (!slug) return "field";
  return /^[a-z]/.test(slug) ? slug : `f_${slug}`;
}

/** Add _2, _3 ... until the key is unused. */
export function uniqueFieldKey(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    if (!used.has(`${base}_${n}`)) return `${base}_${n}`;
  }
}
