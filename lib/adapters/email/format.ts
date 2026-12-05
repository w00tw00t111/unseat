// Formatting helpers shared by the email drivers.

import type { EmailAddress } from "./types";

/** `{ name: "Acme Support", address: "help@acme.example" }` -> `"Acme Support" <help@acme.example>` */
export function formatAddress(address: EmailAddress): string {
  if (!address.name) return address.address;
  // Quote the name and drop characters that would break the header.
  const name = address.name.replace(/["\\\r\n<>]/g, "").trim();
  return name ? `"${name}" <${address.address}>` : address.address;
}

/** Threading headers for an outbound email. */
export function threadingHeaders(msg: { messageId: string; inReplyTo?: string; references?: string[] }) {
  const headers: Record<string, string> = { "Message-ID": msg.messageId };
  if (msg.inReplyTo) headers["In-Reply-To"] = msg.inReplyTo;
  if (msg.references && msg.references.length > 0) headers["References"] = msg.references.join(" ");
  return headers;
}
