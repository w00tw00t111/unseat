// Loop protection: spot emails written by a machine, not a person.
//
// If we answered out-of-office replies, bounces or mailing lists, two
// autoresponders could email each other forever and create a ticket every
// time. So intake drops these before anything is stored.

/** Subjects that out-of-office and auto-reply tools put on their messages. */
const AUTO_REPLY_SUBJECTS: RegExp[] = [
  /^\s*(automatic|auto)[ -]?reply\b/i, // Outlook "Automatic reply:", "Auto-Reply:"
  /^\s*autoreply\b/i,
  /^\s*out of (the )?office\b/i,
  /^\s*ooo\b/i,
  /^\s*away from (the )?office\b/i,
  /^\s*on vacation\b/i,
  /^\s*abwesenheitsnotiz\b/i, // German
  /^\s*r[ée]ponse automatique\b/i, // French
  /^\s*respuesta autom[áa]tica\b/i, // Spanish
  /^\s*automatisch antwoord\b/i, // Dutch
  /^\s*(undeliverable|undelivered mail|delivery status notification|mail delivery failed)\b/i, // bounces
];

/**
 * Senders that are always machines (bounce senders). "noreply@" addresses are
 * NOT dropped: monitoring tools often email support from one and still need a
 * ticket. Intake just never auto-acknowledges them.
 */
const MACHINE_SENDERS = /^(mailer-daemon|postmaster)@/i;

/**
 * The Auto-Submitted value for a message we send, by who wrote it (RFC 3834).
 * Workflow replies and auto-acks ("system") and auto-sent AI answers ("ai")
 * are automatic replies; a person's reply is not marked.
 */
export function autoSubmittedFor(authorType: string): "auto-replied" | undefined {
  return authorType === "system" || authorType === "ai" ? "auto-replied" : undefined;
}

/** Addresses we must never send an automatic reply to. */
export const NO_REPLY_SENDERS = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)[@+.-]/i;

export type AutoReplyInput = {
  /** Lower-cased header names to values. */
  headers: Record<string, string>;
  subject: string;
  fromAddress: string;
};

/**
 * Returns why the email looks automatic, or null if it looks like a person wrote it.
 * The reason is logged so an admin can see why a message was dropped.
 */
export function detectAutoReply({ headers, subject, fromAddress }: AutoReplyInput): string | null {
  const get = (name: string) => headers[name]?.trim().toLowerCase() ?? "";

  // RFC 3834: anything other than "no" means a machine sent it.
  const autoSubmitted = get("auto-submitted");
  if (autoSubmitted && autoSubmitted !== "no") return `Auto-Submitted: ${autoSubmitted}`;

  const precedence = get("precedence");
  if (["bulk", "junk", "list", "auto_reply"].includes(precedence)) return `Precedence: ${precedence}`;

  // Older non-standard markers still used by some autoresponders.
  if (headers["x-autoreply"] !== undefined) return "X-Autoreply header";
  if (headers["x-autorespond"] !== undefined) return "X-Autorespond header";

  // Delivery reports (bounces) are multipart/report.
  if (get("content-type").startsWith("multipart/report")) return "Delivery report";

  if (MACHINE_SENDERS.test(fromAddress.trim())) return `Machine sender: ${fromAddress}`;

  if (AUTO_REPLY_SUBJECTS.some((pattern) => pattern.test(subject))) return `Auto-reply subject: ${subject}`;

  return null;
}
