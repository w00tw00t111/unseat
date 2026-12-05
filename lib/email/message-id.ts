// Message-IDs for the emails we send.
//
// Every outbound email gets an id we generate, so replies can be threaded back
// to the right ticket. Notification emails to agents carry a long random token:
// it is the proof that an agent's emailed reply is genuine (a spoofer can fake
// the From header but can't guess the token). See docs/decisions.md D26.

import { randomBytes } from "node:crypto";

/** Reply or acknowledgement to a requester: <unseat-123-1a2b3c4d5e6f@acme.example> */
export function replyMessageId(ticketNumber: number, domain: string): string {
  return `<unseat-${ticketNumber}-${randomBytes(6).toString("hex")}@${domain}>`;
}

/** Notification to an agent, with a 128-bit token: <unseat-n-123-<32 hex chars>@acme.example> */
export function notificationMessageId(ticketNumber: number, domain: string): string {
  return `<unseat-n-${ticketNumber}-${randomBytes(16).toString("hex")}@${domain}>`;
}

/** The 32-hex-char token inside a notification Message-ID, or null. */
export function tokenFromNotificationId(messageId: string): string | null {
  const match = messageId.match(/^<unseat-n-\d+-([0-9a-f]{32})@/i);
  return match ? match[1].toLowerCase() : null;
}

/**
 * The Reply-To address of a notification: "help+n-<token>@acme.example".
 * A second place for the token, in case a mail provider rewrites our
 * Message-ID: the agent's reply is addressed to it, so it comes back in To.
 */
export function notificationReplyAddress(supportAddress: string, token: string): string {
  const [local, domain] = supportAddress.toLowerCase().split("@");
  return `${local.split("+")[0]}+n-${token}@${domain}`;
}

/**
 * Tokens found in To/Cc addresses like "help+n-<token>@acme.example".
 * Only our own support domains count, so a lookalike domain can't carry one.
 */
export function tokensFromAddresses(addresses: string[], supportDomains: string[]): string[] {
  const domains = new Set(supportDomains.map((d) => d.toLowerCase()));
  const tokens = new Set<string>();
  for (const address of addresses) {
    const match = address.trim().toLowerCase().match(/^[^@+\s]+\+n-([0-9a-f]{32})@([^@\s]+)$/);
    if (match && domains.has(match[2])) tokens.add(match[1]);
  }
  return [...tokens];
}
