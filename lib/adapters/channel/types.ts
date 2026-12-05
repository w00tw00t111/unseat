// The channel contract.
//
// A channel is where conversations happen: email today, Microsoft Teams in
// v1.5, maybe Slack later. Each channel turns its own messages into one shape
// so tickets, AI, workflows and reports never care where a message came from.

export type Channel = "email" | "teams" | "slack";

export type NormalizedMessage = {
  channel: Channel;
  /** Provider message id (Message-ID for email). Used to dedupe. */
  externalId: string;
  /** Ids this message replies to, used for threading. */
  replyToIds: string[];
  /** Channel-specific conversation key (Teams conversation id later). */
  threadKey: string | null;
  from: { address: string; name?: string };
  to: { address: string; name?: string }[];
  cc: { address: string; name?: string }[];
  subject: string;
  bodyText: string;
  /** Untrusted. Sanitize before rendering (Rule 9). */
  bodyHtml: string | null;
  receivedAt: Date;
};

export type OutgoingMessage = {
  bodyText: string;
  bodyHtml?: string;
  /** Extra recipients to keep on the conversation. */
  cc?: { address: string; name?: string }[];
};

export interface ChannelAdapter {
  channel: Channel;
  receive(input: unknown): Promise<NormalizedMessage>;
  send(ticketId: string, message: OutgoingMessage): Promise<void>;
}
