import { describe, expect, it } from "vitest";
import { stripPlusTag } from "./headers";
import { notificationMessageId, notificationReplyAddress, tokenFromNotificationId, tokensFromAddresses } from "./message-id";

describe("notification tokens", () => {
  it("round-trips a token between Message-ID and Reply-To address", () => {
    const id = notificationMessageId(12, "acme-robotics.example");
    const token = tokenFromNotificationId(id);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    const replyTo = notificationReplyAddress("Help@Acme-Robotics.example", token!);
    expect(replyTo).toBe(`help+n-${token}@acme-robotics.example`);
    expect(tokensFromAddresses([replyTo.toUpperCase()], ["acme-robotics.example"])).toEqual([token]);
  });

  it("only reads tokens on our own domains", () => {
    const token = "0123456789abcdef0123456789abcdef";
    expect(tokensFromAddresses([`help+n-${token}@evil.example`], ["acme-robotics.example"])).toEqual([]);
    expect(tokensFromAddresses([`help+n-short@acme-robotics.example`], ["acme-robotics.example"])).toEqual([]);
    expect(tokensFromAddresses(["help@acme-robotics.example"], ["acme-robotics.example"])).toEqual([]);
  });

  it("ignores ids that are not notification ids", () => {
    expect(tokenFromNotificationId("<unseat-12-abc@acme.example>")).toBeNull();
  });
});

describe("stripPlusTag", () => {
  it("drops the plus tag", () => {
    expect(stripPlusTag("Help+n-abc@Acme.example")).toBe("help@acme.example");
    expect(stripPlusTag("help@acme.example")).toBe("help@acme.example");
  });
});
