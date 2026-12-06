// Rule 8 guard and planning for the "related" step (spec 8.1).
//
// The model sees the new ticket and up to 8 candidates we found in SQL, and
// returns matches. Here we keep only matches that name one of those
// candidates (a number it made up, or one the agent can't be shown, is
// dropped) and turn each into a suggestion:
// - a duplicate at or above the admin's threshold: a merge suggestion, the
//   older ticket kept as the primary (the same oldest-first default as a
//   merge started by hand);
// - anything else: a "related" link suggestion.
// Nothing is merged or linked here. A person approves first.

import type { RelatedOutput } from "./schemas";

export type RelatedMatch = RelatedOutput["matches"][number];

export type PlannedSuggestion =
  | {
      type: "merge_tickets";
      otherNumber: number;
      primaryNumber: number;
      secondaryNumbers: number[];
      reason: string;
      confidence: number;
    }
  | { type: "link_tickets"; otherNumber: number; linkType: "related"; relation: RelatedMatch["relation"]; reason: string; confidence: number };

/** Matches for listed candidates only, one per ticket (the most confident), best first. */
export function keepCandidateMatches(matches: RelatedMatch[], candidateNumbers: readonly number[], selfNumber: number): RelatedMatch[] {
  const allowed = new Set(candidateNumbers);
  const best = new Map<number, RelatedMatch>();
  for (const m of matches) {
    if (!allowed.has(m.ticketNumber) || m.ticketNumber === selfNumber) continue;
    const seen = best.get(m.ticketNumber);
    if (!seen || m.confidence > seen.confidence) best.set(m.ticketNumber, m);
  }
  return [...best.values()].sort((a, b) => b.confidence - a.confidence);
}

/** One suggestion per kept match. */
export function planSuggestions(input: {
  ticketNumber: number;
  matches: RelatedMatch[];
  candidateNumbers: readonly number[];
  threshold: number;
}): PlannedSuggestion[] {
  return keepCandidateMatches(input.matches, input.candidateNumbers, input.ticketNumber).map((m) => {
    const reason = m.reason.trim().slice(0, 300);
    if (m.relation === "duplicate" && m.confidence >= input.threshold) {
      const primaryNumber = Math.min(m.ticketNumber, input.ticketNumber);
      const secondary = Math.max(m.ticketNumber, input.ticketNumber);
      return { type: "merge_tickets", otherNumber: m.ticketNumber, primaryNumber, secondaryNumbers: [secondary], reason, confidence: m.confidence };
    }
    return { type: "link_tickets", otherNumber: m.ticketNumber, linkType: "related", relation: m.relation, reason, confidence: m.confidence };
  });
}

/**
 * The key that remembers a pair of tickets, whichever side it is seen from,
 * so a dismissed pair is never suggested again.
 */
export function pairKey(a: number, b: number): string {
  return `${Math.min(a, b)}:${Math.max(a, b)}`;
}
