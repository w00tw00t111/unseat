// Which ticket does an inbound email belong to?
//
// The order comes from the product spec (Section 9):
//   1. In-Reply-To / References match a Message-ID we stored or sent.
//   2. The subject carries our "[#123]" token.
//   3. Otherwise it's a new ticket.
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

export type ThreadLookups = {
  /** Ticket id of any stored message (or sent notification) with one of these Message-IDs. */
  findTicketByMessageIds(messageIds: string[]): Promise<string | null>;
  /** The ticket with this number plus everyone already on the conversation. */
  findTicketByNumber(number: number): Promise<{ ticketId: string; participants: string[] } | null>;
};

export type ThreadDecision =
  | { kind: "existing"; ticketId: string; matchedBy: "headers" | "subject" }
  | { kind: "new" };

export async function decideThread(
  email: { replyToIds: string[]; subject: string; fromAddress: string },
  lookups: ThreadLookups,
): Promise<ThreadDecision> {
  if (email.replyToIds.length > 0) {
    const ticketId = await lookups.findTicketByMessageIds(email.replyToIds);
    if (ticketId) return { kind: "existing", ticketId, matchedBy: "headers" };
  }

  const number = ticketNumberFromSubject(email.subject);
  if (number !== null) {
    const ticket = await lookups.findTicketByNumber(number);
    // A subject token is easy to type, so it only threads mail from someone
    // already on that conversation. Otherwise a stranger could add messages to
    // any ticket just by guessing "[#5]". Strangers get a new ticket instead.
    const from = normalizeAddress(email.fromAddress);
    if (ticket && ticket.participants.map(normalizeAddress).includes(from)) {
      return { kind: "existing", ticketId: ticket.ticketId, matchedBy: "subject" };
    }
  }

  return { kind: "new" };
}
