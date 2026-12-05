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
