import { describe, expect, it } from "vitest";
import { linkify } from "./linkify";

const links = (text: string) => linkify(text).filter((p) => p.kind === "link").map((p) => p.text);

describe("linkify", () => {
  it("finds http and https links and keeps the text around them", () => {
    expect(linkify("See https://acme-robotics.example/help/42 for steps")).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", text: "https://acme-robotics.example/help/42", href: "https://acme-robotics.example/help/42" },
      { kind: "text", text: " for steps" },
    ]);
    expect(links("plain http://intranet.example/a?b=1&c=2#top")).toEqual(["http://intranet.example/a?b=1&c=2#top"]);
  });

  it("drops trailing sentence punctuation", () => {
    expect(links("Read https://a.example/x. Then https://b.example/y, and https://c.example/z!")).toEqual([
      "https://a.example/x",
      "https://b.example/y",
      "https://c.example/z",
    ]);
    expect(links('"https://q.example/quoted"')).toEqual(["https://q.example/quoted"]);
  });

  it("handles parentheses: wrapped links lose the bracket, balanced ones keep it", () => {
    expect(links("(see https://a.example/help)")).toEqual(["https://a.example/help"]);
    expect(links("https://wiki.example/Foo_(bar) is useful")).toEqual(["https://wiki.example/Foo_(bar)"]);
    expect(links("[https://a.example/x].")).toEqual(["https://a.example/x"]);
  });

  it("ignores other schemes and links glued to a word", () => {
    expect(links("javascript:alert(1) data:text/html,hi ftp://x.example mailto:a@b.example")).toEqual([]);
    expect(links("xhttps://evil.example")).toEqual([]);
    expect(links("https://")).toEqual([]);
  });

  it("handles the AI answer's Sources list", () => {
    const text = "Restart the VPN.\n\nSources:\n- Set up VPN: https://help.acme-robotics.example/help/7\n- MFA: https://help.acme-robotics.example/help/9";
    expect(links(text)).toEqual(["https://help.acme-robotics.example/help/7", "https://help.acme-robotics.example/help/9"]);
    expect(linkify(text).map((p) => p.text).join("")).toBe(text);
  });
});
