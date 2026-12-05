import { describe, expect, it } from "vitest";
import { buildEml } from "@/lib/adapters/email/dev-inbound";
import { parseEml } from "./parse-eml";

describe("parseEml", () => {
  it("parses headers, addresses, bodies and threading ids", async () => {
    const eml = [
      'From: "Ann Lee" <Ann@Acme-Robotics.example>',
      "To: help@acme.example",
      "Cc: Bob <bob@acme-robotics.example>",
      "Subject: VPN down",
      "Message-ID: <m1@acme-robotics.example>",
      "In-Reply-To: <unseat-1-abc@acme.example>",
      "References: <first@x> <unseat-1-abc@acme.example>",
      "Authentication-Results: mx.example; spf=pass; dkim=pass; dmarc=pass",
      "Auto-Submitted: no",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "It stopped working this morning.",
    ].join("\r\n");
    const email = await parseEml(eml);
    expect(email.from).toEqual({ address: "ann@acme-robotics.example", name: "Ann Lee" });
    expect(email.cc).toEqual([{ address: "bob@acme-robotics.example", name: "Bob" }]);
    expect(email.messageId).toBe("<m1@acme-robotics.example>");
    expect(email.inReplyTo).toBe("<unseat-1-abc@acme.example>");
    expect(email.references).toEqual(["<first@x>", "<unseat-1-abc@acme.example>"]);
    expect(email.auth).toEqual({ spf: "pass", dkim: "pass", dmarc: "pass" });
    expect(email.headers["auto-submitted"]).toBe("no");
    expect(email.text.trim()).toBe("It stopped working this morning.");
    expect(email.raw?.toString()).toContain("VPN down");
  });

  it("round-trips the dev JSON shape, including html", async () => {
    const email = await parseEml(
      buildEml({ from: "ann@acme-robotics.example", subject: "Hi", text: "plain", html: "<p>rich</p>", headers: { Precedence: "bulk" } }),
    );
    expect(email.subject).toBe("Hi");
    expect(email.html).toContain("<p>rich</p>");
    expect(email.headers.precedence).toBe("bulk");
    expect(email.messageId).toMatch(/^<dev-.+@localhost>$/);
  });

  it("refuses header injection through JSON values", async () => {
    const email = await parseEml(buildEml({ from: "ann@acme-robotics.example", subject: "Hi\r\nBcc: x@evil.example", text: "" }));
    expect(email.headers.bcc).toBeUndefined();
  });
});
