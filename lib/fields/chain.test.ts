import { describe, expect, it } from "vitest";
import {
  chainDepth,
  chainIssues,
  chainOrder,
  childRequirementApplies,
  clearInvalidChildren,
  optionPath,
  optionsFor,
  possibleParents,
  validateChain,
  type ChainDef,
} from "./chain";
import { parsePastedOptions } from "./paste";

const make: ChainDef = {
  key: "make",
  label: "Make",
  type: "dropdown",
  options: [
    { value: "toyota", label: "Toyota" },
    { value: "honda", label: "Honda" },
    { value: "tesla", label: "Tesla" },
  ],
};
const model: ChainDef = {
  key: "model",
  label: "Model",
  type: "dropdown",
  dependsOn: "make",
  options: [
    { value: "corolla", label: "Corolla", parent: "toyota" },
    { value: "camry", label: "Camry", parent: "toyota" },
    { value: "civic", label: "Civic", parent: "honda" },
  ],
};
const color: ChainDef = {
  key: "color",
  label: "Color",
  type: "dropdown",
  dependsOn: "model",
  options: [
    { value: "blue", label: "Blue", parent: "corolla" },
    { value: "blue_2", label: "Blue", parent: "civic" },
    { value: "red", label: "Red", parent: "civic" },
  ],
};
const office: ChainDef = { key: "office", label: "Office", type: "dropdown", options: [{ value: "hq", label: "HQ" }] };
// Stored out of order on purpose: chainOrder puts children after parents.
const defs = [color, office, model, make];

describe("chain order and depth", () => {
  it("puts each child right after its parent", () => {
    expect(chainOrder(defs).map((d) => d.key)).toEqual(["office", "make", "model", "color"]);
  });

  it("counts depth and offers only fields that leave room for another level", () => {
    expect([make, model, color].map((d) => chainDepth(defs, d.key))).toEqual([1, 2, 3]);
    expect(possibleParents(defs).map((d) => d.key).sort()).toEqual(["make", "model", "office"]);
    expect(possibleParents([...defs, { ...office, key: "tags", type: "multiselect" }]).map((d) => d.key)).not.toContain("tags");
  });

  it("treats a child of an archived parent as a plain field", () => {
    const archivedMake = { ...make, archived: true };
    expect(optionsFor(model, [archivedMake, model], {})).toHaveLength(3);
    expect(chainIssues([archivedMake, model], { model: "civic" })).toEqual({});
  });
});

describe("optionsFor", () => {
  it("lists only the options under the current parent value", () => {
    expect(optionsFor(make, defs, {})).toHaveLength(3);
    expect(optionsFor(model, defs, {})).toEqual([]);
    expect(optionsFor(model, defs, { make: "toyota" }).map((o) => o.value)).toEqual(["corolla", "camry"]);
    expect(optionsFor(model, defs, { make: "tesla" })).toEqual([]);
    expect(optionsFor(color, defs, { make: "honda", model: "civic" }).map((o) => o.value)).toEqual(["blue_2", "red"]);
  });
});

describe("chainIssues", () => {
  it("accepts a full chain and a partial one", () => {
    expect(chainIssues(defs, { make: "honda", model: "civic", color: "red" })).toEqual({});
    expect(chainIssues(defs, { make: "honda" })).toEqual({});
  });

  it("reports a child without a parent value and one under the wrong parent", () => {
    expect(chainIssues(defs, { model: "civic" })).toEqual({ model: "Choose a Make first" });
    expect(chainIssues(defs, { make: "toyota", model: "civic" })).toEqual({ model: "Civic isn't a Model of Toyota" });
    expect(chainIssues(defs, { make: "honda", model: "civic", color: "blue" })).toEqual({ color: "Blue isn't a Color of Civic" });
  });
});

describe("clearInvalidChildren", () => {
  it("clears the child and grandchild when the parent changes", () => {
    const { values, cleared } = clearInvalidChildren(defs, { make: "toyota", model: "civic", color: "red", office: "hq" });
    expect(values).toEqual({ make: "toyota", office: "hq" });
    expect(cleared).toEqual([
      { key: "model", oldValue: "civic", parentKey: "make" },
      { key: "color", oldValue: "red", parentKey: "model" },
    ]);
  });

  it("clears children when the parent is emptied, and keeps what still fits", () => {
    expect(clearInvalidChildren(defs, { model: "civic", color: "red" }).values).toEqual({});
    expect(clearInvalidChildren(defs, { make: "honda", model: "civic", color: "red" }).cleared).toEqual([]);
  });

  it("leaves keys set on purpose for chainIssues to report", () => {
    const { values, cleared } = clearInvalidChildren(defs, { make: "toyota", model: "civic", color: "red" }, { keep: ["model"] });
    expect(values.model).toBe("civic");
    expect(cleared).toEqual([]);
  });
});

describe("validateChain", () => {
  it("keeps a valid prefix and drops an invalid child with everything below it", () => {
    expect(validateChain(defs, { make: "toyota" })).toEqual({ accepted: { make: "toyota" }, dropped: [] });
    expect(validateChain(defs, { make: "toyota", model: "civic", color: "red" })).toEqual({
      accepted: { make: "toyota" },
      dropped: [
        { key: "model", reason: "Civic isn't a Model of Toyota" },
        { key: "color", reason: "Choose a Model first" },
      ],
    });
  });

  it("checks a proposed child against the parent the ticket already has", () => {
    expect(validateChain(defs, { model: "civic" }, { make: "honda" }).accepted).toEqual({ model: "civic" });
    expect(validateChain(defs, { model: "civic" }, { make: "toyota" }).dropped).toHaveLength(1);
  });
});

describe("required children and labels", () => {
  it("only requires a child when its parent value has children", () => {
    expect(childRequirementApplies(model, defs, { make: "toyota" })).toBe(true);
    expect(childRequirementApplies(model, defs, { make: "tesla" })).toBe(false);
    expect(childRequirementApplies(model, defs, {})).toBe(false);
    expect(childRequirementApplies(make, defs, {})).toBe(true);
  });

  it("shows a child option with its parents", () => {
    expect(optionPath(color, defs, "red")).toBe("Honda › Civic › Red");
    expect(optionPath(make, defs, "honda")).toBe("Honda");
  });
});

describe("parsePastedOptions", () => {
  it("adds options under parents matched by label or value, any case", () => {
    const result = parsePastedOptions("Toyota, Prius\nhonda, Accord\n\nTOYOTA, Yaris", make.options, model.options);
    expect(result.add).toEqual([
      { label: "Prius", parent: "toyota" },
      { label: "Accord", parent: "honda" },
      { label: "Yaris", parent: "toyota" },
    ]);
    expect(result.summary).toBe("3 options under 2 parents");
    expect(result.errors).toEqual([]);
  });

  it("lists unknown parents and malformed lines, and skips duplicates", () => {
    const result = parsePastedOptions("Toyota, corolla\nFord, Focus\nJust a name\nHonda, Fit\nhonda, FIT", make.options, model.options);
    expect(result.add).toEqual([{ label: "Fit", parent: "honda" }]);
    expect(result.duplicates).toBe(2);
    expect(result.errors).toEqual([`Line 2: there's no "Ford" to put it under.`, `Line 3: write it as "Parent, Option".`]);
  });

  it("splits on the first comma only", () => {
    expect(parsePastedOptions("Civic, Blue, metallic", model.options, []).add).toEqual([{ label: "Blue, metallic", parent: "civic" }]);
  });
});
