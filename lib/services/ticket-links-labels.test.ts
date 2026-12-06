import { describe, expect, it } from "vitest";
import { groupLinks, linkLabel } from "./ticket-links-labels";

describe("linkLabel", () => {
  it("reads each link from its own end", () => {
    expect(linkLabel("split_from", "outgoing")).toBe("Split from");
    expect(linkLabel("split_from", "incoming")).toBe("Split off");
    expect(linkLabel("duplicate_of", "incoming")).toBe("Has duplicates");
    expect(linkLabel("related", "outgoing")).toBe(linkLabel("related", "incoming"));
  });
});

describe("groupLinks", () => {
  it("groups by heading in panel order and puts related both ways in one group", () => {
    const links = [
      { id: "1", type: "related" as const, direction: "incoming" as const },
      { id: "2", type: "duplicate_of" as const, direction: "incoming" as const },
      { id: "3", type: "related" as const, direction: "outgoing" as const },
      { id: "4", type: "duplicate_of" as const, direction: "outgoing" as const },
      { id: "5", type: "merged_into" as const, direction: "incoming" as const },
    ];
    expect(groupLinks(links).map((g) => [g.label, g.links.map((l) => l.id)])).toEqual([
      ["Merged into this", ["5"]],
      ["Duplicate of", ["4"]],
      ["Has duplicates", ["2"]],
      ["Related", ["1", "3"]],
    ]);
    expect(groupLinks([])).toEqual([]);
  });
});
