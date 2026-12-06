// Which ticket does an inbound email belong to?
//
// The order comes from the product spec (Section 9):
//   1. In-Reply-To / References match a Message-ID we stored or sent.
//   2. The subject carries our "[#123]" token.
//   3. Otherwise it's a new ticket.
//
// A ticket that was merged into another is closed and points at the ticket
// that now holds its conversation. Whichever way an email finds the merged
// ticket, it lands on that one instead, so a reply to an old thread never
// opens yet another ticket.
//
// The database lookups are passed in, so this logic is a pure function that
// unit tests can run without Postgres.

import { normalizeAddress } from "./headers";

/** Matches the token we put in every outbound subject, e.g. "Re: VPN down [#123]". */
const SUBJECT_TOKEN = /\[#(\d{1,9})\]/;

export function ticketNumberFromSubject(subject: string): number | null {
  const match = subject.match(SUBJECT_TOKEN);
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/** Adds the token once: "VPN down" becomes "VPN down [#123]". */
export function withSubjectToken(subject: string, ticketNumber: number): string {
  const clean = subject.replace(SUBJECT_TOKEN, "").replace(/\s{2,}/g, " ").trim();
  return `${clean || "(no subject)"} [#${ticketNumber}]`;
}

/**
 * The Message-IDs an email replies to, most specific first: In-Reply-To (the
 * one email it answers), then References from newest to oldest. References
 * lists the whole thread oldest first, and after a split its older entries
 * may live on a different ticket than the newer ones. The newest is the
 * conversation the person is actually in, so it must win.
 */
export function replyIdsInOrder(inReplyTo: string | null, references: string[]): string[] {
  const ordered = [inReplyTo, ...[...references].reverse()].filter((id): id is string => Boolean(id));
  return [...new Set(ordered)];
}

export type ThreadLookups = {
  /**
   * Ticket id of the stored message (or sent notification) carrying the
   * first of these Message-IDs that matches anything, in list order.
   */
  findTicketByMessageIds(messageIds: string[]): Promise<string | null>;
  /**
   * The ticket with this number plus everyone already on the conversation.
   * For a merged ticket, the people on the ticket it was merged into count too.
   */
  findTicketByNumber(number: number): Promise<{ ticketId: string; participants: string[] } | null>;
  /** Follows the merge pointer: the ticket that holds this one's conversation now. */
  resolveMerged(ticketId: string): Promise<{ ticketId: string; mergedFromNumber: number | null }>;
};

export type ThreadDecision =
  | {
      kind: "existing";
      ticketId: string;
      matchedBy: "headers" | "subject";
      /** Set when the email found a merged ticket and was moved on to its primary. */
      redirectedFrom: number | null;
    }
  | { kind: "new" };

export async function decideThread(
  email: { replyToIds: string[]; subject: string; fromAddress: string },
  lookups: ThreadLookups,
): Promise<ThreadDecision> {
  if (email.replyToIds.length > 0) {
    const found = await lookups.findTicketByMessageIds(email.replyToIds);
    if (found) {
      const resolved = await lookups.resolveMerged(found);
      return { kind: "existing", ticketId: resolved.ticketId, matchedBy: "headers", redirectedFrom: resolved.mergedFromNumber };
    }
  }

  const number = ticketNumberFromSubject(email.subject);
  if (number !== null) {
    const ticket = await lookups.findTicketByNumber(number);
    // A subject token is easy to type, so it only threads mail from someone
    // already on that conversation. Otherwise a stranger could add messages to
    // any ticket just by guessing "[#5]". Strangers get a new ticket instead.
    const from = normalizeAddress(email.fromAddress);
    if (ticket && ticket.participants.map(normalizeAddress).includes(from)) {
      const resolved = await lookups.resolveMerged(ticket.ticketId);
      return { kind: "existing", ticketId: resolved.ticketId, matchedBy: "subject", redirectedFrom: resolved.mergedFromNumber };
    }
  }

  return { kind: "new" };
}
