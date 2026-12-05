import { describe, expect, it } from "vitest";
import {
  normalizeMessageId,
  parseAddress,
  parseAddressList,
  parseAuthenticationResults,
  parseMessageIdList,
} from "./headers";

describe("message ids", () => {
  it("normalizes brackets and whitespace", () => {
    expect(normalizeMessageId(" abc@x ")).toBe("<abc@x>");
    expect(normalizeMessageId("<abc@x>")).toBe("<abc@x>");
    expect(normalizeMessageId("")).toBeNull();
    expect(normalizeMessageId("has space@x")).toBeNull();
  });

  it("parses References lists and drops duplicates", () => {
    expect(parseMessageIdList("<a@x> <b@y>\r\n <a@x>")).toEqual(["<a@x>", "<b@y>"]);
    expect(parseMessageIdList("bare@x")).toEqual(["<bare@x>"]);
    expect(parseMessageIdList(undefined)).toEqual([]);
  });
});

describe("addresses", () => {
  it("parses names and lower-cases addresses", () => {
    expect(parseAddress('"Ann Lee" <Ann@Acme.Example>')).toEqual({ address: "ann@acme.example", name: "Ann Lee" });
    expect(parseAddress("bob@acme.example")).toEqual({ address: "bob@acme.example" });
    expect(parseAddress("not an address")).toBeNull();
  });

  it("splits lists without breaking quoted commas", () => {
    expect(parseAddressList('"Lee, Ann" <ann@acme.example>, bob@acme.example')).toEqual([
      { address: "ann@acme.example", name: "Lee, Ann" },
      { address: "bob@acme.example" },
    ]);
  });
});

describe("authentication results", () => {
  it("reads spf, dkim and dmarc verdicts", () => {
    expect(parseAuthenticationResults("mx.example; spf=pass smtp.mailfrom=a; dkim=pass header.d=a; dmarc=pass")).toEqual({
      spf: "pass",
      dkim: "pass",
      dmarc: "pass",
    });
  });

  it("treats softfail as fail and leaves missing checks out", () => {
    expect(parseAuthenticationResults("mx.example; spf=softfail")).toEqual({ spf: "fail" });
    expect(parseAuthenticationResults(undefined)).toEqual({});
  });
});
