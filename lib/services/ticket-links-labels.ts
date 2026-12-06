// How a ticket link reads from each end. A link is stored once (source to
// target), so "#130 was split from #123" reads "Split from #123" on #130 and
// "Split off: #130" on #123. Plain data, no database: the links service, the
// sidebar panel and unit tests all share it.

import type { TICKET_LINK_TYPES } from "@/lib/db/schema/enums";

export type LinkType = (typeof TICKET_LINK_TYPES)[number];
export type LinkDirection = "outgoing" | "incoming";

/** Group heading in the Links panel, as read from this ticket. */
const LABELS: Record<LinkType, Record<LinkDirection, string>> = {
  merged_into: { outgoing: "Merged into", incoming: "Merged into this" },
  split_from: { outgoing: "Split from", incoming: "Split off" },
  cloned_from: { outgoing: "Cloned from", incoming: "Clones" },
  duplicate_of: { outgoing: "Duplicate of", incoming: "Has duplicates" },
  // Symmetric: stored once, reads the same from both ends.
  related: { outgoing: "Related", incoming: "Related" },
  parent_of: { outgoing: "Parent of", incoming: "Part of" },
};

export function linkLabel(type: LinkType, direction: LinkDirection): string {
  return LABELS[type][direction];
}

/** Panel order: what this ticket is part of first, everyday links last. */
const ORDER: LinkType[] = ["merged_into", "parent_of", "split_from", "cloned_from", "duplicate_of", "related"];

/** Groups links by their heading, in panel order. "related" both ways is one group. */
export function groupLinks<T extends { type: LinkType; direction: LinkDirection }>(links: T[]): { label: string; links: T[] }[] {
  const groups = new Map<string, { label: string; rank: number; links: T[] }>();
  for (const link of links) {
    const label = linkLabel(link.type, link.direction);
    // Outgoing before incoming within a type: "Duplicate of" above "Has duplicates".
    const rank = ORDER.indexOf(link.type) * 2 + (link.direction === "incoming" && link.type !== "related" ? 1 : 0);
    const group = groups.get(label) ?? { label, rank, links: [] };
    group.links.push(link);
    groups.set(label, group);
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank).map(({ label, links: items }) => ({ label, links: items }));
}
