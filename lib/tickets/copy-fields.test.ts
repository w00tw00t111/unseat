import { describe, expect, it } from "vitest";
import { cleanSubject, copiedCustom, defaultSplitSubject, expandChains, isExcerptOf, rewriteImageIds } from "./copy-fields";

// Make -> Model -> Color, plus an unrelated field and an archived one.
const defs = [
  { key: "make", dependsOn: null },
  { key: "model", dependsOn: "make" },
  { key: "color", dependsOn: "model" },
  { key: "site", dependsOn: null },
  { key: "old", dependsOn: null, archived: true },
];

describe("expandChains", () => {
  it("takes a dependent dropdown chain whole, whichever level was ticked", () => {
    expect(expandChains(defs, ["model"])).toEqual(["make", "model", "color"]);
    expect(expandChains(defs, ["make"])).toEqual(["make", "model", "color"]);
    expect(expandChains(defs, ["site"])).toEqual(["site"]);
  });

  it("ignores archived and unknown fields", () => {
    expect(expandChains(defs, ["old", "nope"])).toEqual([]);
  });
});

describe("copiedCustom", () => {
  const values = { make: "acme", model: "r2", color: "red", site: "", old: "x", stray: 1 };

  it("copies every active, non-empty field when no keys are given", () => {
    expect(copiedCustom(defs, values)).toEqual({ make: "acme", model: "r2", color: "red" });
  });

  it("copies only the ticked chains", () => {
    expect(copiedCustom(defs, { ...values, site: "hq" }, ["site"])).toEqual({ site: "hq" });
    expect(copiedCustom(defs, values, ["color"])).toEqual({ make: "acme", model: "r2", color: "red" });
  });

  it("never copies archived fields or empty multiselects", () => {
    expect(copiedCustom([...defs, { key: "tags", dependsOn: null }], { old: "x", tags: [] })).toEqual({});
  });
});

describe("subjects", () => {
  it("strips reply prefixes and ticket tokens", () => {
    expect(cleanSubject("Re: FW: [#123] VPN on new laptop")).toBe("VPN on new laptop");
    expect(cleanSubject("AW: Re[2]: Printer")).toBe("Printer");
  });

  it("falls back to 'Split from #n' when the subject is the original's", () => {
    const original = { number: 123, subject: "Printer offline" };
    expect(defaultSplitSubject("Re: [#123] Printer offline", original)).toBe("Split from #123: Printer offline");
    expect(defaultSplitSubject(null, original)).toBe("Split from #123: Printer offline");
    expect(defaultSplitSubject("Re: VPN on new laptop", original)).toBe("VPN on new laptop");
  });
});

describe("isExcerptOf", () => {
  const body = "Hi,\n\nThe printer is offline again.\nAlso, my VPN won't connect\non the new laptop.\n\nThanks";

  it("accepts text from the message, even with different line breaks", () => {
    expect(isExcerptOf("my VPN won't connect on the new laptop.", body)).toBe(true);
    expect(isExcerptOf("  The printer is offline again. ", null, body)).toBe(true);
  });

  it("refuses text that isn't word for word in the message (Rule 9)", () => {
    expect(isExcerptOf("My VPN does not connect", body)).toBe(false);
    expect(isExcerptOf("   ", body)).toBe(false);
    expect(isExcerptOf("anything", null, undefined)).toBe(false);
  });
});

describe("rewriteImageIds", () => {
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";
  const c = "33333333-3333-4333-8333-333333333333";

  it("points pictures at the copies and drops pictures that weren't copied", () => {
    const html = `<p>Hi</p><img src="/api/attachments/${a}" alt="x"><img src="/api/attachments/${b}"><img src="https://example.com/logo.png">`;
    expect(rewriteImageIds(html, [{ sourceId: a, copyId: c }])).toBe(
      `<p>Hi</p><img src="/api/attachments/${c}" alt="x"><img src="https://example.com/logo.png">`,
    );
  });
});
