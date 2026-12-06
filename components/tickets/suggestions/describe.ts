// Timeline sentences for AI suggestions: the "related" step, a proposed
// suggestion, and a person's decision on it. Pure, so the timeline stays
// small and these stay easy to test. Each returns the words after the
// actor's name ("Sam dismissed the suggestion to merge with #96").

type Meta = Record<string, unknown>;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const ticket = (v: unknown) => (num(v) ? `#${num(v)}` : "another ticket");

/** The "related" pipeline step: what it compared and what it suggested. */
export function describeRelatedStep(meta: Meta): string {
  if (meta.status === "error") return "couldn't look for duplicates (failed)";
  const candidates = num(meta.candidates) ?? 0;
  if (candidates === 0) return "looked for duplicates: no similar tickets";
  const found = `${candidates} candidate${candidates === 1 ? "" : "s"}`;
  const suggestions = Array.isArray(meta.suggestions) ? (meta.suggestions as Meta[]) : [];
  if (suggestions.length === 0) return `looked for duplicates: ${found}, none matched`;
  const parts = suggestions.map((s) =>
    s.type === "merge_tickets" ? `merging with ${ticket(s.otherNumber)}` : `linking ${ticket(s.otherNumber)} as related`,
  );
  return `looked for duplicates: ${found}, suggested ${parts.join(" and ")}`;
}

/** A suggestion the AI wrote for an agent to approve. */
export function describeActionProposed(meta: Meta): string {
  switch (meta.actionType) {
    case "merge_tickets":
      return `suggested merging with ${ticket(meta.otherNumber)}`;
    case "link_tickets":
      return `suggested ${ticket(meta.otherNumber)} may be related`;
    case "split_ticket":
      return typeof meta.title === "string" ? `suggested splitting out “${meta.title}”` : "suggested splitting this email";
    default:
      return "proposed an action for approval";
  }
}

/** A person's answer to a suggestion. */
export function describeActionDecided(meta: Meta): string {
  const other = ticket(meta.otherNumber);
  const what =
    meta.actionType === "merge_tickets"
      ? `the suggestion to merge with ${other}`
      : meta.actionType === "link_tickets"
        ? `the suggestion to link ${other}`
        : meta.actionType === "split_ticket"
          ? "a suggestion to split this email"
          : "a suggestion";
  switch (meta.decision) {
    case "dismissed":
      return `dismissed ${what}`;
    case "linked_instead":
      return `linked ${other} as related instead of merging`;
    case "approved":
      if (meta.actionType === "link_tickets") return `linked ${other} as related, as suggested`;
      if (meta.actionType === "split_ticket" && num(meta.newNumber)) return `approved splitting out #${num(meta.newNumber)}`;
      return `approved ${what}`;
    default:
      return `decided on ${what}`;
  }
}
