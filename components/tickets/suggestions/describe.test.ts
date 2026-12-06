import { describe, expect, it } from "vitest";
import { describeActionDecided, describeActionProposed, describeRelatedStep } from "./describe";

describe("suggestion timeline sentences", () => {
  it("describes the related step", () => {
    expect(describeRelatedStep({ candidates: 0, modelCalled: false })).toBe("looked for duplicates: no similar tickets");
    expect(describeRelatedStep({ candidates: 2, suggestions: [] })).toBe("looked for duplicates: 2 candidates, none matched");
    expect(
      describeRelatedStep({
        candidates: 2,
        suggestions: [
          { type: "merge_tickets", otherNumber: 96 },
          { type: "link_tickets", otherNumber: 97 },
        ],
      }),
    ).toBe("looked for duplicates: 2 candidates, suggested merging with #96 and linking #97 as related");
    expect(describeRelatedStep({ status: "error" })).toBe("couldn't look for duplicates (failed)");
  });

  it("describes proposals", () => {
    expect(describeActionProposed({ actionType: "merge_tickets", otherNumber: 96 })).toBe("suggested merging with #96");
    expect(describeActionProposed({ actionType: "split_ticket", title: "VPN access" })).toBe("suggested splitting out “VPN access”");
    expect(describeActionProposed({ actionType: "approval" })).toBe("proposed an action for approval");
  });

  it("describes decisions", () => {
    expect(describeActionDecided({ actionType: "merge_tickets", decision: "dismissed", otherNumber: 96 })).toBe("dismissed the suggestion to merge with #96");
    expect(describeActionDecided({ actionType: "merge_tickets", decision: "approved", otherNumber: 96 })).toBe("approved the suggestion to merge with #96");
    expect(describeActionDecided({ actionType: "merge_tickets", decision: "linked_instead", otherNumber: 96 })).toBe("linked #96 as related instead of merging");
    expect(describeActionDecided({ actionType: "link_tickets", decision: "approved", otherNumber: 97 })).toBe("linked #97 as related, as suggested");
    expect(describeActionDecided({ actionType: "split_ticket", decision: "approved", newNumber: 130 })).toBe("approved splitting out #130");
    expect(describeActionDecided({ actionType: "split_ticket", decision: "dismissed" })).toBe("dismissed a suggestion to split this email");
  });
});
