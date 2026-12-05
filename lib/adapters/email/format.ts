// Formatting helpers shared by the email drivers.

import type { EmailAddress, OutboundEmail } from "./types";

/** `{ name: "Acme Support", address: "help@acme.example" }` -> `"Acme Support" <help@acme.example>` */
export function formatAddress(address: EmailAddress): string {
  if (!address.name) return address.address;
  // Quote the name and drop characters that would break the header.
  const name = address.name.replace(/["\\\r\n<>]/g, "").trim();
  return name ? `"${name}" <${address.address}>` : address.address;
}

/** Extra headers for an outbound email: threading, and Auto-Submitted on automatic mail. */
export function outboundHeaders(msg: Pick<OutboundEmail, "messageId" | "inReplyTo" | "references" | "autoSubmitted">) {
  const headers: Record<string, string> = { "Message-ID": msg.messageId };
  if (msg.inReplyTo) headers["In-Reply-To"] = msg.inReplyTo;
  if (msg.references && msg.references.length > 0) headers["References"] = msg.references.join(" ");
  if (msg.autoSubmitted) headers["Auto-Submitted"] = msg.autoSubmitted;
  return headers;
}
