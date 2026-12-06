// The services an approved suggestion runs: merge, split and add a link.
//
// One thin wrapper per operation, so the suggestions service depends on a
// small, stable shape. Each runs as the approving user (never the AI), and
// each service checks its own permissions and ticket visibility again.
// Merge and split are given the actionId, so they mark the suggestion
// executed in the same transaction as the change itself.

import "server-only";
import type { Actor } from "@/lib/auth/actor";
import * as ticketLinks from "./ticket-links";
import * as ticketMerge from "./ticket-merge";
import * as ticketSplit from "./ticket-split";

export type MergeRunInput = {
  primaryNumber: number;
  secondaryNumbers: number[];
  notifySecondary: boolean;
  notifyPrimary: boolean;
  addRecipients: boolean;
  note?: string;
  fieldChoices?: Record<string, number>;
  noticeText?: { secondary?: string; primary?: string };
  actionId: string;
};

export type SplitRunInput = {
  number: number;
  mode: "excerpt";
  excerpt: { messageId: string; text: string };
  subject: string;
  fields: { team: boolean; category: boolean; tags: boolean; priority: boolean; assignee: boolean; custom: string[] };
  notifyRequester: boolean;
  actionId: string;
};

export async function runMerge(actor: Actor, input: MergeRunInput): Promise<{ primaryNumber: number; merged: number[]; groupId: string }> {
  const result = await ticketMerge.merge(actor, input);
  return { primaryNumber: result.primaryNumber, merged: result.merged.map((m) => m.number), groupId: result.groupId };
}

/** After a merge commits: its emails, ticket.merged workflows and the summary refresh. */
export const runMergeFollowUps = ticketMerge.runMergeFollowUps;

export async function runSplit(actor: Actor, input: SplitRunInput): Promise<{ newNumber: number }> {
  const result = await ticketSplit.split(actor, input);
  return { newNumber: result.newNumber };
}

export async function runAddLink(actor: Actor, input: { number: number; otherNumber: number; type: "related" }): Promise<{ id: string }> {
  return ticketLinks.addLink(actor, input);
}
