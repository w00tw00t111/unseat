import { describe, expect, it } from "vitest";
import { formatAddress, outboundHeaders } from "./format";

describe("outboundHeaders", () => {
  it("adds threading headers when there are any", () => {
    expect(outboundHeaders({ messageId: "<a@x.example>" })).toEqual({ "Message-ID": "<a@x.example>" });
    expect(outboundHeaders({ messageId: "<b@x.example>", inReplyTo: "<a@x.example>", references: ["<z@x.example>", "<a@x.example>"] })).toEqual({
      "Message-ID": "<b@x.example>",
      "In-Reply-To": "<a@x.example>",
      References: "<z@x.example> <a@x.example>",
    });
  });

  it("marks automatic mail with Auto-Submitted (RFC 3834)", () => {
    expect(outboundHeaders({ messageId: "<c@x.example>", autoSubmitted: "auto-replied" })).toMatchObject({ "Auto-Submitted": "auto-replied" });
    expect(outboundHeaders({ messageId: "<d@x.example>" })).not.toHaveProperty("Auto-Submitted");
  });
});

describe("formatAddress", () => {
  it("quotes display names and drops characters that would break the header", () => {
    expect(formatAddress({ address: "help@acme-robotics.example" })).toBe("help@acme-robotics.example");
    expect(formatAddress({ address: "help@acme-robotics.example", name: 'Acme "Support" <Desk>' })).toBe('"Acme Support Desk" <help@acme-robotics.example>');
  });
});
