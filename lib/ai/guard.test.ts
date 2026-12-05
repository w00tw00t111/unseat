import { describe, expect, it } from "vitest";
import { decideAutoSend, filterAiCustomValues, type FieldDefForGuard } from "./guard";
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
  { key: "device_type", type: "dropdown", options: [{ value: "laptop", label: "Laptop" }, { value: "desktop", label: "Desktop" }], aiFillable: true, archived: false },
  { key: "apps", type: "multiselect", options: [{ value: "outlook", label: "Outlook" }, { value: "teams", label: "Teams" }], aiFillable: true, archived: false },
  { key: "asset_count", type: "number", options: [], aiFillable: true, archived: false },
  { key: "cost_center", type: "text", options: [], aiFillable: false, archived: false },
  { key: "old_field", type: "text", options: [], aiFillable: true, archived: true },
  { key: "owner", type: "agent", options: [], aiFillable: true, archived: false },
  { key: "vip", type: "checkbox", options: [], aiFillable: true, archived: false },
  { key: "due", type: "date", options: [], aiFillable: true, archived: false },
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
