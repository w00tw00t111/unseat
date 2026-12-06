// The "related" step's guard (spec 8.1): the model's answer is parsed with
// zod, and only matches naming one of our candidates become suggestions.

import { describe, expect, it } from "vitest";
import { keepCandidateMatches, pairKey, planSuggestions } from "./related";
import { RelatedOutput } from "./schemas";

describe("RelatedOutput and keepCandidateMatches", () => {
  it("drops ticket numbers that were not candidates (and the ticket itself)", () => {
    const output = RelatedOutput.parse({
      matches: [
        { ticketNumber: 96, relation: "duplicate", confidence: 0.9, reason: "Same Outlook prompt" },
        { ticketNumber: 7, relation: "duplicate", confidence: 0.99, reason: "Made up" },
        { ticketNumber: 105, relation: "related", confidence: 0.8, reason: "Itself" },
      ],
    });
    expect(keepCandidateMatches(output.matches, [96, 100], 105).map((m) => m.ticketNumber)).toEqual([96]);
  });

  it("keeps the most confident match per ticket, best first", () => {
    const kept = keepCandidateMatches(
      [
        { ticketNumber: 96, relation: "related", confidence: 0.5, reason: "a" },
        { ticketNumber: 100, relation: "related", confidence: 0.7, reason: "b" },
        { ticketNumber: 96, relation: "duplicate", confidence: 0.8, reason: "c" },
      ],
      [96, 100],
      105,
    );
    expect(kept.map((m) => [m.ticketNumber, m.confidence])).toEqual([
      [96, 0.8],
      [100, 0.7],
    ]);
  });

  it("rejects out-of-range confidence and more than 3 matches", () => {
    expect(RelatedOutput.safeParse({ matches: [{ ticketNumber: 1, relation: "duplicate", confidence: 1.5, reason: "" }] }).success).toBe(false);
    const four = Array.from({ length: 4 }, (_, i) => ({ ticketNumber: i + 1, relation: "related", confidence: 0.5, reason: "" }));
    expect(RelatedOutput.safeParse({ matches: four }).success).toBe(false);
  });
});

describe("planSuggestions", () => {
  const matches = [
    { ticketNumber: 96, relation: "duplicate" as const, confidence: 0.9, reason: "Same issue" },
    { ticketNumber: 98, relation: "duplicate" as const, confidence: 0.6, reason: "Maybe the same" },
    { ticketNumber: 99, relation: "related" as const, confidence: 0.95, reason: "Same outage" },
  ];

  it("a duplicate at or above the threshold is a merge into the older ticket; the rest are related links", () => {
    const planned = planSuggestions({ ticketNumber: 105, matches, candidateNumbers: [96, 98, 99], threshold: 0.75 });
    expect(planned).toEqual([
      { type: "link_tickets", otherNumber: 99, linkType: "related", relation: "related", reason: "Same outage", confidence: 0.95 },
      { type: "merge_tickets", otherNumber: 96, primaryNumber: 96, secondaryNumbers: [105], reason: "Same issue", confidence: 0.9 },
      { type: "link_tickets", otherNumber: 98, linkType: "related", relation: "duplicate", reason: "Maybe the same", confidence: 0.6 },
    ]);
  });

  it("the threshold is inclusive", () => {
    const [only] = planSuggestions({ ticketNumber: 105, matches: [matches[0]], candidateNumbers: [96], threshold: 0.9 });
    expect(only.type).toBe("merge_tickets");
  });

  it("pairKey is the same from either side", () => {
    expect(pairKey(105, 96)).toBe("96:105");
    expect(pairKey(96, 105)).toBe("96:105");
  });
});
