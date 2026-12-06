// The department tree rules: depth, loops, order and labels.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));

const { ancestorsOf, checkPlacement, inTreeOrder, subtreeHeight } = await import("./teams");

// IT > Infra > Network, and HR.
const nodes = [
  { id: "it", parentId: null, name: "IT", position: 0 },
  { id: "infra", parentId: "it", name: "Infrastructure", position: 0 },
  { id: "net", parentId: "infra", name: "Network", position: 0 },
  { id: "hr", parentId: null, name: "HR", position: 1 },
  { id: "apps", parentId: "it", name: "Apps", position: 1 },
];

describe("department tree", () => {
  it("walks up to the top, and stops at a loop", () => {
    const parents = new Map(nodes.map((n) => [n.id, n.parentId]));
    expect(ancestorsOf("net", parents)).toEqual(["net", "infra", "it"]);
    const loop = new Map<string, string | null>([["a", "b"], ["b", "a"]]);
    expect(ancestorsOf("a", loop)).toEqual(["a", "b"]);
  });

  it("measures subtree height", () => {
    expect(subtreeHeight("it", nodes)).toBe(3);
    expect(subtreeHeight("net", nodes)).toBe(1);
  });

  it("allows up to three levels and refuses a fourth", () => {
    expect(checkPlacement(null, "infra", nodes)).toBeNull(); // a new team under Infra: level 3
    expect(checkPlacement(null, "net", nodes)).toBe("Departments go at most 3 levels deep.");
    expect(checkPlacement("hr", "apps", nodes)).toBeNull(); // HR under Apps: level 3
    expect(checkPlacement("infra", "hr", nodes)).toBeNull(); // HR > Infra > Network: 3 levels
    expect(checkPlacement("it", "hr", nodes)).toBe("Departments go at most 3 levels deep."); // IT's subtree is 3 deep
  });

  it("refuses loops", () => {
    expect(checkPlacement("it", "net", nodes)).toBe("A department can't go under itself or one of its own sub-departments.");
    expect(checkPlacement("it", "it", nodes)).toBe("A department can't go under itself or one of its own sub-departments.");
  });

  it("orders parents before children and labels the path", () => {
    expect(inTreeOrder(nodes).map((n) => [n.label, n.depth])).toEqual([
      ["IT", 0],
      ["IT › Infrastructure", 1],
      ["IT › Infrastructure › Network", 2],
      ["IT › Apps", 1],
      ["HR", 0],
    ]);
  });
});
