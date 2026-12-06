// Dependent dropdowns: Make → Model → Color.
//
// Each level is an ordinary dropdown field. A child field names its parent
// field (`dependsOn`, the parent's key), and each of its options names the
// parent option it belongs under (`parent`, the parent option's value).
//
// These helpers are pure (no database), so the ticket service, the AI
// filter, workflows, the settings page and the ticket sidebar all apply the
// same rules:
// - a child value must sit under the ticket's current parent value;
// - a child with no parent value is empty;
// - changing a parent clears the children (and grandchildren) that no
//   longer fit.

/** At most three levels: Make → Model → Color. */
export const MAX_CHAIN_DEPTH = 3;

export type ChainOption = { value: string; label: string; parent?: string };

/** The parts of a field definition the chain rules need. */
export type ChainDef = {
  key: string;
  label: string;
  type: string;
  dependsOn?: string | null;
  options: ChainOption[];
  archived?: boolean;
};

type Values = Record<string, unknown>;

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/** All chainOrder needs: a key, the parent's key, and whether it's archived. */
type ChainLink = Pick<ChainDef, "key" | "dependsOn" | "archived">;

function activeByKey<T extends ChainLink>(defs: T[]): Map<string, T> {
  return new Map(defs.filter((d) => !d.archived).map((d) => [d.key, d]));
}

/** The active parent field of `def`, if it has one. */
export function parentOf<T extends ChainDef>(def: ChainDef, defs: T[]): T | undefined {
  return def.dependsOn ? activeByKey(defs).get(def.dependsOn) : undefined;
}

/** How deep a field sits: 1 for a top-level field, 2 for a child, 3 for a grandchild. */
export function chainDepth(defs: ChainDef[], key: string): number {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  let depth = 1;
  let current = byKey.get(key);
  const seen = new Set<string>();
  while (current?.dependsOn && !seen.has(current.key)) {
    seen.add(current.key);
    current = byKey.get(current.dependsOn);
    depth += 1;
  }
  return depth;
}

/** Fields a new field may depend on: active dropdowns that leave room for one more level. */
export function possibleParents<T extends ChainDef>(defs: T[]): T[] {
  return defs.filter((d) => !d.archived && d.type === "dropdown" && chainDepth(defs, d.key) < MAX_CHAIN_DEPTH);
}

/**
 * The fields in display order with each child placed right after its
 * parent (and grandchildren after them). Fields keep their own order
 * otherwise. A child whose parent is missing or archived stays where it is.
 */
export function chainOrder<T extends ChainLink>(defs: T[]): T[] {
  const byKey = activeByKey(defs);
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const def of defs) {
    const parent = def.dependsOn ? byKey.get(def.dependsOn) : undefined;
    if (parent && !def.archived) children.set(parent.key, [...(children.get(parent.key) ?? []), def]);
    else roots.push(def);
  }
  const out: T[] = [];
  const visit = (def: T) => {
    out.push(def);
    for (const child of children.get(def.key) ?? []) visit(child);
  };
  roots.forEach(visit);
  return out;
}

/**
 * The options to offer for `def` given the ticket's values: all of them for
 * a top-level field, only those under the current parent value for a child,
 * none while the parent is empty.
 */
export function optionsFor(def: ChainDef, defs: ChainDef[], values: Values): ChainOption[] {
  if (!def.dependsOn) return def.options;
  if (!parentOf(def, defs)) return def.options; // parent archived: the child behaves as a plain field
  const parentValue = values[def.dependsOn];
  if (isEmpty(parentValue)) return [];
  return def.options.filter((o) => o.parent === parentValue);
}

/** True when `value` is an allowed value for `def` under the current parent value. */
function fits(def: ChainDef, defs: ChainDef[], values: Values, value: unknown): boolean {
  return optionsFor(def, defs, values).some((o) => o.value === value);
}

/**
 * Chain problems in a complete set of values, by field key: a child set
 * while its parent is empty, or a child value that isn't under the parent's.
 */
export function chainIssues(defs: ChainDef[], values: Values): Record<string, string> {
  const issues: Record<string, string> = {};
  for (const def of chainOrder(defs)) {
    if (def.archived || !def.dependsOn || isEmpty(values[def.key])) continue;
    const parent = parentOf(def, defs);
    if (!parent) continue;
    const parentValue = values[parent.key];
    if (isEmpty(parentValue)) {
      issues[def.key] = `Choose a ${parent.label} first`;
    } else if (!fits(def, defs, values, values[def.key])) {
      const option = def.options.find((o) => o.value === values[def.key]);
      const parentLabel = parent.options.find((o) => o.value === parentValue)?.label ?? String(parentValue);
      issues[def.key] = `${option?.label ?? String(values[def.key])} isn't a ${def.label} of ${parentLabel}`;
    }
  }
  return issues;
}

export type ClearedValue = { key: string; oldValue: unknown; parentKey: string };

/**
 * Remove child values that no longer fit their parent, from the top down, so
 * clearing a Model also clears its Color. Keys in `keep` were set on purpose
 * in this change: they're left for chainIssues to report rather than
 * silently thrown away.
 */
export function clearInvalidChildren(
  defs: ChainDef[],
  values: Values,
  options: { keep?: Iterable<string> } = {},
): { values: Values; cleared: ClearedValue[] } {
  const keep = new Set(options.keep ?? []);
  const next: Values = { ...values };
  const cleared: ClearedValue[] = [];
  for (const def of chainOrder(defs)) {
    if (def.archived || !def.dependsOn || keep.has(def.key) || isEmpty(next[def.key])) continue;
    if (!parentOf(def, defs)) continue;
    if (!fits(def, defs, next, next[def.key])) {
      cleared.push({ key: def.key, oldValue: next[def.key], parentKey: def.dependsOn });
      delete next[def.key];
    }
  }
  return { values: next, cleared };
}

/**
 * For values proposed all at once (by the AI, say): keep what's valid from
 * the top down and drop the rest. A partial chain (a Make with no Model) is
 * fine; a child that doesn't fit is dropped with a reason, and so is
 * everything below it. `current` is what the ticket already holds.
 */
export function validateChain(
  defs: ChainDef[],
  proposed: Values,
  current: Values = {},
): { accepted: Values; dropped: { key: string; reason: string }[] } {
  const merged: Values = { ...current, ...proposed };
  const accepted: Values = { ...proposed };
  const dropped: { key: string; reason: string }[] = [];
  for (const def of chainOrder(defs)) {
    if (def.archived || !def.dependsOn || !parentOf(def, defs)) continue;
    const value = merged[def.key];
    if (isEmpty(value) || fits(def, defs, merged, value)) continue;
    const reason = chainIssues(defs, merged)[def.key] ?? "Doesn't fit its parent";
    if (def.key in proposed) dropped.push({ key: def.key, reason });
    delete accepted[def.key];
    delete merged[def.key];
  }
  return { accepted, dropped };
}

/**
 * "Required" on a child only counts when the chosen parent value has child
 * options. With no parent value, the parent's own "Required" covers it.
 */
export function childRequirementApplies(def: ChainDef, defs: ChainDef[], values: Values): boolean {
  if (!def.dependsOn || !parentOf(def, defs)) return true;
  return optionsFor(def, defs, values).length > 0;
}

/** "Toyota › Corolla": a child option with its parent's label, for reports and filters. */
export function optionPath(def: ChainDef, defs: ChainDef[], value: string): string {
  const option = def.options.find((o) => o.value === value);
  if (!option) return value;
  const parent = def.dependsOn ? defs.find((d) => d.key === def.dependsOn) : undefined;
  if (!parent || !option.parent) return option.label;
  return `${optionPath(parent, defs, option.parent)} › ${option.label}`;
}
