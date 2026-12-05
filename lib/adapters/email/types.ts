// The email adapter contract.
//
// The app only talks to email through this interface. Resend implements it on
// Vercel and in Docker; a "capture" driver writes outbound mail to disk for
// local dev and tests. IMAP/SMTP or Microsoft Graph could be added later
// without changing any service.

export type EmailAddress = { address: string; name?: string };

/** A file sent with an email. With contentId it is inline: the HTML shows it as <img src="cid:...">. */
export type OutboundAttachment = {
  filename: string;
  contentType: string;
  content: Buffer;
  /** Without angle brackets, e.g. "3f2b...@unseat". */
  contentId?: string;
};

export type OutboundEmail = {
  from: EmailAddress;
  to: EmailAddress[];
  cc?: EmailAddress[];
  replyTo?: EmailAddress;
  subject: string;
  text: string;
  html?: string;
  /** Our own Message-ID, e.g. <unseat-123-abc@example.com>. */
  messageId: string;
  /** Threading headers so the reply lands in the same conversation. */
  inReplyTo?: string;
  references?: string[];
  /**
   * Sent as the `Auto-Submitted` header (RFC 3834) on mail no person wrote,
   * so other systems' autoresponders don't answer it. Agent replies have none.
   */
  autoSubmitted?: "auto-replied" | "auto-generated";
  attachments?: OutboundAttachment[];
};

export type InboundAttachment = {
  filename: string;
  contentType: string;
  size: number;
  /** Raw bytes, fetched from the provider if the webhook only had metadata. */
  content: Buffer;
  /** The Content-ID the HTML uses to show it (cid:...), normalized: no brackets, lower case. */
  contentId: string | null;
  /** How the sender's mail program labelled it. Inline parts are usually pictures in the HTML. */
  disposition: "inline" | "attachment" | null;
};

export type InboundEmail = {
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  from: EmailAddress;
  to: EmailAddress[];
  cc: EmailAddress[];
  subject: string;
  text: string;
  /** Untrusted HTML exactly as received. Sanitize before rendering (Rule 9). */
  html: string | null;
  /** Lower-cased header names to values, for auto-reply detection. */
  headers: Record<string, string>;
  /** SPF/DKIM/DMARC verdicts if the provider supplies them. */
  auth: { spf?: "pass" | "fail" | "none"; dkim?: "pass" | "fail" | "none"; dmarc?: "pass" | "fail" | "none" };
  attachments: InboundAttachment[];
  /** The full original message, stored as .eml in blob storage when available. */
  raw: Buffer | null;
};

export interface EmailAdapter {
  /**
   * Send one email. messageId is ours (the Message-ID header we set);
   * providerId is the provider's own id for the send, kept for support
   * lookups (null when the driver has none).
   */
  send(msg: OutboundEmail): Promise<{ messageId: string; providerId: string | null }>;
  /** Verify the webhook signature, then fetch body/attachments if needed. */
  parseInbound(req: Request): Promise<InboundEmail>;
}
