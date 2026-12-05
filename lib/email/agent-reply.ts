// Is this inbound email a genuine reply from an agent?
//
// Agents may answer a ticket by replying to the notification email Unseat sent
// them. From headers are easy to fake, so a reply only counts when ALL of
// these hold (product spec Section 9, decision D26):
//   1. From belongs to an agent or admin.
//   2. In-Reply-To or References contains the Message-ID of a notification
//      that was sent to that same person about that same ticket. The id holds
//      a random 128-bit token, which a spoofer can't guess.
//   3. If the provider reported SPF/DKIM/DMARC results, none of them failed.
// Anything else is stored as an unverified message and nothing is sent.

import type { InboundEmail } from "@/lib/adapters/email/types";

export type AgentReplySender = { id: string; role: "admin" | "agent" | "requester" } | null;

/** A notifications row whose Message-ID appears in the email's reply headers. */
export type MatchedNotification = { userId: string; ticketId: string; emailMessageId: string };

export type AgentReplyCheck =
  | { verified: true; notificationMessageId: string }
  | { verified: false; reason: string };

export function checkAgentReply(input: {
  sender: AgentReplySender;
  ticketId: string;
  replyToIds: string[];
  /** Notifications found by looking up `replyToIds`. */
  notifications: MatchedNotification[];
  auth: InboundEmail["auth"];
}): AgentReplyCheck {
  const { sender, ticketId, replyToIds, notifications, auth } = input;

  if (!sender || (sender.role !== "agent" && sender.role !== "admin")) {
    return { verified: false, reason: "Sender is not an agent" };
  }

  // Only trust notifications whose id really is in this email's headers.
  const inHeaders = new Set(replyToIds);
  const candidates = notifications.filter((n) => inHeaders.has(n.emailMessageId));
  if (candidates.length === 0) {
    return { verified: false, reason: "No notification token in reply headers" };
  }

  const match = candidates.find((n) => n.userId === sender.id && n.ticketId === ticketId);
  if (!match) {
    const otherUser = candidates.some((n) => n.ticketId === ticketId);
    return {
      verified: false,
      reason: otherUser ? "Notification was sent to a different agent" : "Notification is for a different ticket",
    };
  }

  const failed = (["spf", "dkim", "dmarc"] as const).filter((check) => auth[check] === "fail");
  if (failed.length > 0) {
    return { verified: false, reason: `Sender authentication failed: ${failed.join(", ")}` };
  }

  return { verified: true, notificationMessageId: match.emailMessageId };
}
