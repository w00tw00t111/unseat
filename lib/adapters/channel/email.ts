// The email channel.
//
// receive() turns a parsed email into the channel-neutral NormalizedMessage
// that the rest of the app (AI, reports, Teams later) can read without knowing
// about email headers. send() is given by the caller because building a reply
// needs the ticket's thread (recipients, CCs, Message-IDs), which lives in the
// database; adapters never touch the database (Rule 14).

import type { InboundEmail } from "@/lib/adapters/email/types";
import type { ChannelAdapter, NormalizedMessage, OutgoingMessage } from "./types";

export function normalizeEmail(email: InboundEmail): NormalizedMessage {
  return {
    channel: "email",
    externalId: email.messageId,
    replyToIds: [...new Set([email.inReplyTo, ...email.references].filter((id): id is string => Boolean(id)))],
    threadKey: null,
    from: email.from,
    to: email.to,
    cc: email.cc,
    subject: email.subject,
    bodyText: email.text,
    bodyHtml: email.html,
    receivedAt: new Date(),
  };
}

export function createEmailChannel(send: (ticketId: string, message: OutgoingMessage) => Promise<void>): ChannelAdapter {
  return {
    channel: "email",
    async receive(input) {
      return normalizeEmail(input as InboundEmail);
    },
    send,
  };
}
