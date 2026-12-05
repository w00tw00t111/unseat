// Is this inbound email a genuine reply from an agent?
//
// Agents may answer a ticket by replying to the notification email Unseat sent
// them. From headers are easy to fake, so a reply only counts when ALL of
// these hold (product spec Section 9, decision D26):
//   1. From belongs to an agent or admin.
//   2. The email carries the token of a notification that was sent to that
//      same person about that same ticket. The token (random, 128-bit, so a
//      spoofer can't guess it) can arrive in two places (decision D48):
//      - In-Reply-To / References: the notification's Message-ID, or
//      - To / Cc: the notification's Reply-To address "help+n-<token>@...",
//        in case a mail provider rewrote our Message-ID.
//   3. If the provider reported SPF/DKIM/DMARC results, none of them failed.
// Anything else is stored as an unverified message and nothing is sent.

import type { InboundEmail } from "@/lib/adapters/email/types";
import { tokenFromNotificationId } from "./message-id";

export type AgentReplySender = { id: string; role: "admin" | "agent" | "requester" } | null;

/** A notifications row whose Message-ID or token appears in the email. */
export type MatchedNotification = { userId: string; ticketId: string; emailMessageId: string };

export type AgentReplyCheck =
  | { verified: true; notificationMessageId: string }
  | { verified: false; reason: string };

export function checkAgentReply(input: {
  sender: AgentReplySender;
  ticketId: string;
  replyToIds: string[];
  /** Tokens from "+n-<token>" addresses in To/Cc (see tokensFromAddresses). */
  addressTokens?: string[];
  /** Notifications found by looking up `replyToIds` and `addressTokens`. */
  notifications: MatchedNotification[];
  auth: InboundEmail["auth"];
}): AgentReplyCheck {
  const { sender, ticketId, replyToIds, notifications, auth } = input;
  const addressTokens = new Set((input.addressTokens ?? []).map((t) => t.toLowerCase()));

  if (!sender || (sender.role !== "agent" && sender.role !== "admin")) {
    return { verified: false, reason: "Sender is not an agent" };
  }

  // Only trust notifications whose token really is in this email.
  const inHeaders = new Set(replyToIds);
  const candidates = notifications.filter((n) => {
    if (inHeaders.has(n.emailMessageId)) return true;
    const token = tokenFromNotificationId(n.emailMessageId);
    return token !== null && addressTokens.has(token);
  });
  if (candidates.length === 0) {
    return { verified: false, reason: "No notification token in the email" };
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
