import { describe, expect, it } from "vitest";
import { stripQuotedText } from "./quotes";

describe("stripQuotedText", () => {
  it("cuts Gmail-style quotes", () => {
    const text = "Thanks, that fixed it.\n\nOn Mon, 1 Dec 2026 at 09:00, Acme Support <help@acme.example> wrote:\n> Try restarting.";
    expect(stripQuotedText(text)).toBe("Thanks, that fixed it.");
  });

  it("cuts a wrapped Gmail header", () => {
    const text = "Done.\n\nOn Mon, 1 Dec 2026 at 09:00, Acme Support <\nhelp@acme.example> wrote:\n> old";
    expect(stripQuotedText(text)).toBe("Done.");
  });

  it("cuts Outlook-style quotes", () => {
    const text = "Still broken.\r\n\r\nFrom: Acme Support <help@acme.example>\r\nSent: Monday\r\nSubject: Re: VPN";
    expect(stripQuotedText(text)).toBe("Still broken.");
    expect(stripQuotedText("Yes.\n-----Original Message-----\nold")).toBe("Yes.");
  });

  it("keeps a normal line that starts with From:", () => {
    expect(stripQuotedText("From: my desk, the printer is jammed.")).toBe("From: my desk, the printer is jammed.");
  });

  it("returns the whole text when everything is quoted", () => {
    expect(stripQuotedText("> only quoted")).toBe("> only quoted");
  });
});
