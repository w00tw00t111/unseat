import { describe, expect, it } from "vitest";
import { checkAgentReply, type MatchedNotification } from "./agent-reply";

const AGENT = { id: "agent-1", role: "agent" as const };
const TOKEN = "<unseat-n-12-0123456789abcdef0123456789abcdef@acme.example>";
const notification: MatchedNotification = { userId: "agent-1", ticketId: "ticket-12", emailMessageId: TOKEN };

const valid = {
  sender: AGENT,
  ticketId: "ticket-12",
  replyToIds: ["<other@x>", TOKEN],
  notifications: [notification],
  auth: {},
};

describe("checkAgentReply", () => {
  it("passes with a matching token, sender and ticket", () => {
    expect(checkAgentReply(valid)).toEqual({ verified: true, notificationMessageId: TOKEN });
    expect(checkAgentReply({ ...valid, auth: { spf: "pass", dkim: "pass", dmarc: "pass" } }).verified).toBe(true);
    expect(checkAgentReply({ ...valid, sender: { id: "agent-1", role: "admin" } }).verified).toBe(true);
  });

  it("fails for a spoofed From (sender is not an agent)", () => {
    expect(checkAgentReply({ ...valid, sender: null }).verified).toBe(false);
    expect(checkAgentReply({ ...valid, sender: { id: "agent-1", role: "requester" } }).verified).toBe(false);
  });

  it("fails when the notification went to a different agent", () => {
    const result = checkAgentReply({ ...valid, sender: { id: "agent-2", role: "agent" } });
    expect(result).toEqual({ verified: false, reason: "Notification was sent to a different agent" });
  });

  it("fails when the notification is for a different ticket", () => {
    const result = checkAgentReply({ ...valid, ticketId: "ticket-99" });
    expect(result).toEqual({ verified: false, reason: "Notification is for a different ticket" });
  });

  it("passes with the token only in a +n- To address (Message-ID rewritten by the provider)", () => {
    const result = checkAgentReply({ ...valid, replyToIds: [], addressTokens: ["0123456789ABCDEF0123456789abcdef"] });
    expect(result).toEqual({ verified: true, notificationMessageId: TOKEN });
  });

  it("fails when a different agent pastes someone else's +n- address", () => {
    const result = checkAgentReply({
      ...valid,
      sender: { id: "agent-2", role: "agent" },
      replyToIds: [],
      addressTokens: ["0123456789abcdef0123456789abcdef"],
    });
    expect(result.verified).toBe(false);
  });

  it("fails for a stranger mailing a +n- address", () => {
    expect(checkAgentReply({ ...valid, sender: null, replyToIds: [], addressTokens: ["0123456789abcdef0123456789abcdef"] }).verified).toBe(false);
  });

  it("fails when the token is missing from the reply headers", () => {
    expect(checkAgentReply({ ...valid, replyToIds: ["<other@x>"] }).verified).toBe(false);
    expect(checkAgentReply({ ...valid, notifications: [] }).verified).toBe(false);
  });

  it("fails when the provider reports an SPF, DKIM or DMARC failure", () => {
    expect(checkAgentReply({ ...valid, auth: { dmarc: "fail" } })).toEqual({
      verified: false,
      reason: "Sender authentication failed: dmarc",
    });
  });
});
