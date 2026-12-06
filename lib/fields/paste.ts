// "Paste list…" for a child field's options: one line per option,
// "Parent, Child" (for a third-level field, "Model, Color").
//
// Pure, so the settings page can show a live preview while the admin types:
// how many options land under how many parents, which lines name a parent
// that doesn't exist, and how many lines are already there and get skipped.
// Matching is case-insensitive, on the parent's label or value.

import type { ChainOption } from "./chain";

export type PastedOption = { label: string; parent: string };

export type PasteResult = {
  /** New options to add, each under a parent option's value. */
  add: PastedOption[];
  /** One message per line that can't be used, with its line number. */
  errors: string[];
  /** Lines skipped because that option already exists under that parent (or appears twice). */
  duplicates: number;
  /** "12 options under 4 parents" */
  summary: string;
};

const MAX_LABEL = 100;

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

export function parsePastedOptions(text: string, parentOptions: ChainOption[], existing: ChainOption[]): PasteResult {
  const parentByName = new Map<string, string>();
  for (const option of parentOptions) {
    parentByName.set(option.value.toLowerCase(), option.value);
    parentByName.set(option.label.trim().toLowerCase(), option.value);
  }
  const seen = new Set(existing.filter((o) => o.parent).map((o) => `${o.parent}\u0000${o.label.trim().toLowerCase()}`));

  const add: PastedOption[] = [];
  const errors: string[] = [];
  let duplicates = 0;

  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const n = index + 1;
    // Split on the first comma only, so a child name may itself hold commas.
    const comma = line.indexOf(",");
    if (comma === -1) {
      errors.push(`Line ${n}: write it as "Parent, Option".`);
      return;
    }
    const parentName = line.slice(0, comma).trim();
    const label = line.slice(comma + 1).trim();
    if (!parentName || !label) {
      errors.push(`Line ${n}: write it as "Parent, Option".`);
      return;
    }
    if (label.length > MAX_LABEL) {
      errors.push(`Line ${n}: "${label.slice(0, 30)}…" is longer than ${MAX_LABEL} characters.`);
      return;
    }
    const parent = parentByName.get(parentName.toLowerCase());
    if (!parent) {
      errors.push(`Line ${n}: there's no "${parentName}" to put it under.`);
      return;
    }
    const id = `${parent}\u0000${label.toLowerCase()}`;
    if (seen.has(id)) {
      duplicates += 1;
      return;
    }
    seen.add(id);
    add.push({ label, parent });
  });

  const parents = new Set(add.map((o) => o.parent)).size;
  const summary = add.length === 0 ? "No new options" : `${plural(add.length, "option", "options")} under ${plural(parents, "parent", "parents")}`;
  return { add, errors, duplicates, summary };
}
