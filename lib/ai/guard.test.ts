import { describe, expect, it } from "vitest";
import { decideAutoSend, filterAiCustomValues, filterAiTeam, type FieldDefForGuard } from "./guard";
import type { AnswerOutput } from "./schemas";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const goodAnswer: AnswerOutput = {
  decision: "answer",
  answer_md: "Open the portal and click Reset.",
  cited_article_ids: [A],
  confidence: 0.9,
  reason: "Covered",
};
const on = { autoSend: true, threshold: 0.8 };

function decide(answer: Partial<AnswerOutput>, opts: { settings?: typeof on; offered?: string[]; published?: string[] } = {}) {
  return decideAutoSend({
    settings: opts.settings ?? on,
    answer: { ...goodAnswer, ...answer },
    offeredArticleIds: opts.offered ?? [A, B],
    publishedArticleIds: opts.published ?? [A, B],
  });
}

describe("decideAutoSend", () => {
  it("allows a confident, cited, published answer when auto-send is on", () => {
    expect(decide({})).toEqual({ allowed: true, citedArticleIds: [A] });
  });

  it("blocks when auto-send is off (draft-only default)", () => {
    expect(decide({}, { settings: { autoSend: false, threshold: 0.8 } }).allowed).toBe(false);
  });

  it("blocks below the threshold, allows exactly at it", () => {
    expect(decide({ confidence: 0.79 }).allowed).toBe(false);
    expect(decide({ confidence: 0.8 }).allowed).toBe(true);
  });

  it("blocks a NaN confidence", () => {
    expect(decide({ confidence: Number.NaN }).allowed).toBe(false);
  });

  it("blocks handoff and empty answers", () => {
    expect(decide({ decision: "handoff" }).allowed).toBe(false);
    expect(decide({ answer_md: "   " }).allowed).toBe(false);
    expect(decide({ answer_md: null }).allowed).toBe(false);
  });

  it("requires at least one citation (grounded answers only)", () => {
    expect(decide({ cited_article_ids: [] })).toEqual({ allowed: false, reason: "No cited article" });
  });

  it("blocks citations of articles the search step never provided", () => {
    expect(decide({ cited_article_ids: ["33333333-3333-4333-8333-333333333333"] }).allowed).toBe(false);
  });

  it("blocks citations of unpublished articles", () => {
    expect(decide({ cited_article_ids: [A, B] }, { published: [A] }).allowed).toBe(false);
  });
});

const defs: FieldDefForGuard[] = [
  { key: "device_type", label: "device_type", type: "dropdown", options: [{ value: "laptop", label: "Laptop" }, { value: "desktop", label: "Desktop" }], aiFillable: true, archived: false },
  { key: "apps", label: "apps", type: "multiselect", options: [{ value: "outlook", label: "Outlook" }, { value: "teams", label: "Teams" }], aiFillable: true, archived: false },
  { key: "asset_count", label: "asset_count", type: "number", options: [], aiFillable: true, archived: false },
  { key: "cost_center", label: "cost_center", type: "text", options: [], aiFillable: false, archived: false },
  { key: "old_field", label: "old_field", type: "text", options: [], aiFillable: true, archived: true },
  { key: "owner", label: "owner", type: "agent", options: [], aiFillable: true, archived: false },
  { key: "vip", label: "vip", type: "checkbox", options: [], aiFillable: true, archived: false },
  { key: "due", label: "due", type: "date", options: [], aiFillable: true, archived: false },
];

describe("filterAiCustomValues", () => {
  it("accepts values for AI-fillable fields, converted to the field's type", () => {
    const r = filterAiCustomValues(
      [
        { key: "device_type", value: "Laptop" },
        { key: "apps", value: "outlook, Teams" },
        { key: "asset_count", value: "2" },
        { key: "vip", value: "yes" },
        { key: "due", value: "2026-12-24" },
      ],
      defs,
    );
    expect(r.accepted).toEqual({ device_type: "laptop", apps: ["outlook", "teams"], asset_count: 2, vip: true, due: "2026-12-24" });
    expect(r.rejected).toEqual([]);
  });

  it("rejects fields that are not AI-fillable, archived, unknown or user references", () => {
    const r = filterAiCustomValues(
      [
        { key: "cost_center", value: "X" },
        { key: "old_field", value: "X" },
        { key: "role", value: "admin" },
        { key: "owner", value: "someone" },
      ],
      defs,
    );
    expect(r.accepted).toEqual({});
    expect(r.rejected.map((x) => x.key)).toEqual(["cost_center", "old_field", "role", "owner"]);
  });

  it("rejects values outside a dropdown's options and invalid numbers", () => {
    const r = filterAiCustomValues(
      [
        { key: "device_type", value: "toaster" },
        { key: "apps", value: "outlook, solitaire" },
        { key: "asset_count", value: "2.5" },
        { key: "due", value: "next week" },
      ],
      defs,
    );
    expect(r.accepted).toEqual({});
    expect(r.rejected).toHaveLength(4);
  });
});

// Make → Model → Color, as an admin would build it with "Depends on".
const car: FieldDefForGuard[] = [
  {
    key: "make",
    label: "Make",
    type: "dropdown",
    options: [
      { value: "toyota", label: "Toyota" },
      { value: "ford", label: "Ford" },
    ],
    aiFillable: true,
    archived: false,
  },
  {
    key: "model",
    label: "Model",
    type: "dropdown",
    dependsOn: "make",
    options: [
      { value: "corolla", label: "Corolla", parent: "toyota" },
      { value: "camry", label: "Camry", parent: "toyota" },
      { value: "focus", label: "Focus", parent: "ford" },
    ],
    aiFillable: true,
    archived: false,
  },
  {
    key: "color",
    label: "Color",
    type: "dropdown",
    dependsOn: "model",
    options: [
      { value: "blue", label: "Blue", parent: "corolla" },
      { value: "blue_2", label: "Blue", parent: "focus" },
      { value: "red", label: "Red", parent: "focus" },
    ],
    aiFillable: true,
    archived: false,
  },
];

describe("filterAiCustomValues with dependent dropdowns", () => {
  it("accepts a whole chain, whatever order the model listed it in", () => {
    const r = filterAiCustomValues(
      [
        { key: "color", value: "Blue" },
        { key: "model", value: "Corolla" },
        { key: "make", value: "Toyota" },
      ],
      car,
    );
    expect(r.accepted).toEqual({ make: "toyota", model: "corolla", color: "blue" });
    expect(r.rejected).toEqual([]);
  });

  it("accepts a partial chain (a Make alone, or a Make and Model)", () => {
    expect(filterAiCustomValues([{ key: "make", value: "ford" }], car).accepted).toEqual({ make: "ford" });
    expect(filterAiCustomValues([{ key: "make", value: "ford" }, { key: "model", value: "focus" }], car).accepted).toEqual({
      make: "ford",
      model: "focus",
    });
  });

  it("picks the option under the chosen parent when a label repeats", () => {
    const r = filterAiCustomValues(
      [
        { key: "make", value: "ford" },
        { key: "model", value: "focus" },
        { key: "color", value: "blue" },
      ],
      car,
    );
    expect(r.accepted.color).toBe("blue_2");
  });

  it("drops a child that isn't under its parent, and everything below it, with a reason", () => {
    const r = filterAiCustomValues(
      [
        { key: "make", value: "ford" },
        { key: "model", value: "corolla" },
        { key: "color", value: "blue" },
      ],
      car,
    );
    expect(r.accepted).toEqual({ make: "ford" });
    expect(r.rejected).toEqual([
      { key: "model", reason: "Corolla isn't a Model of Ford" },
      expect.objectContaining({ key: "color" }),
    ]);
  });

  it("checks a child alone against the ticket's current parent value", () => {
    expect(filterAiCustomValues([{ key: "model", value: "camry" }], car, { make: "toyota" }).accepted).toEqual({ model: "camry" });
    const wrong = filterAiCustomValues([{ key: "model", value: "camry" }], car, { make: "ford" });
    expect(wrong.accepted).toEqual({});
    expect(wrong.rejected).toEqual([{ key: "model", reason: "Camry isn't a Model of Ford" }]);
  });

  it("drops a child when the parent has no value", () => {
    const r = filterAiCustomValues([{ key: "model", value: "focus" }], car);
    expect(r.accepted).toEqual({});
    expect(r.rejected).toEqual([{ key: "model", reason: "Choose a Make first" }]);
  });

  it("ignores the ticket's old children when the AI changes the parent", () => {
    // The ticket service clears the old Model and Color; they mustn't block the new Make.
    const r = filterAiCustomValues([{ key: "make", value: "toyota" }], car, { make: "ford", model: "focus", color: "red" });
    expect(r.accepted).toEqual({ make: "toyota" });
    expect(r.rejected).toEqual([]);
  });

  it("checks a fillable child against a parent the AI may not set", () => {
    const parentLocked = car.map((d) => (d.key === "make" ? { ...d, aiFillable: false } : d));
    const r = filterAiCustomValues(
      [
        { key: "make", value: "ford" },
        { key: "model", value: "corolla" },
      ],
      parentLocked,
      { make: "toyota" },
    );
    expect(r.accepted).toEqual({ model: "corolla" });
    expect(r.rejected).toEqual([{ key: "make", reason: "Field is not AI-fillable" }]);
  });
});

describe("filterAiTeam", () => {
  const teams = [
    { id: "t-desk", name: "Service Desk" },
    { id: "t-it", name: "IT" },
    { id: "t-net", name: "Network" },
    { id: "t-old", name: "Facilities", archived: true },
  ];
  const onDefault = { enabled: true, teams, currentTeamId: "t-desk", defaultTeamId: "t-desk" };

  it("moves a ticket on the default team to an active team", () => {
    expect(filterAiTeam("t-net", onDefault)).toEqual({ teamId: "t-net" });
  });

  it("accepts a unique team name in place of the id", () => {
    expect(filterAiTeam("network", onDefault)).toEqual({ teamId: "t-net" });
  });

  it("leaves the team alone when the AI proposes nothing or the current team", () => {
    expect(filterAiTeam(null, onDefault)).toEqual({ teamId: null });
    expect(filterAiTeam("  ", onDefault)).toEqual({ teamId: null });
    expect(filterAiTeam("t-desk", onDefault)).toEqual({ teamId: null });
  });

  it("refuses when an admin hasn't turned routing on", () => {
    expect(filterAiTeam("t-net", { ...onDefault, enabled: false })).toEqual({ teamId: null, rejected: "Department routing is turned off" });
  });

  it("refuses archived, unknown and made-up teams", () => {
    expect(filterAiTeam("t-old", onDefault).rejected).toBe("Not an active department");
    expect(filterAiTeam("Facilities", onDefault).rejected).toBe("Not an active department");
    expect(filterAiTeam("a brand new team", onDefault).rejected).toBe("Not an active department");
  });

  it("keeps a ticket a person or workflow already moved", () => {
    expect(filterAiTeam("t-net", { ...onDefault, currentTeamId: "t-it" })).toEqual({ teamId: null, rejected: "Already routed" });
  });

  it("may route a ticket that has no team at all", () => {
    expect(filterAiTeam("t-it", { ...onDefault, currentTeamId: null })).toEqual({ teamId: "t-it" });
  });
});
