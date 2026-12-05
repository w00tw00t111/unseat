// Sign-in emails (magic links and invitations).
//
// These go through the same email adapter and sender as ticket replies, so in
// dev and tests they land in .data/outbox (the capture driver) instead of
// being sent, and they come from the helpdesk's own support address.

import "server-only";
import { randomBytes } from "node:crypto";
import { getEmailAdapter, isEmailConfigured } from "@/lib/adapters/email";
import { getSupportSender } from "@/lib/services/messages";

/** Whether sign-in emails can be sent at all (one source of truth: the email adapter). */
export function canSendAuthEmail(): boolean {
  return isEmailConfigured();
}

async function send(to: string, subject: string, text: string): Promise<void> {
  const from = await getSupportSender();
  await getEmailAdapter().send({
    from: { address: from.address, name: from.name },
    to: [{ address: to }],
    subject,
    text,
    // A random Message-ID: these emails aren't part of any ticket thread.
    messageId: `<unseat-auth-${randomBytes(12).toString("hex")}@${from.domain}>`,
  });
}

export async function sendMagicLinkEmail(to: string, url: string): Promise<void> {
  await send(
    to,
    "Your sign-in link",
    [
      "Use this link to sign in. It works once and expires in 10 minutes.",
      "",
      url,
      "",
      "If you didn't ask for it, you can ignore this email.",
    ].join("\n"),
  );
}

export async function sendInviteEmail(to: string, invitedBy: string, url: string): Promise<void> {
  const { name } = await getSupportSender();
  await send(
    to,
    `You're invited to ${name}`,
    [
      `${invitedBy} added you to the ${name} helpdesk.`,
      "",
      "Sign in with this link. It works once and expires in 10 minutes; after that, ask for a new one on the sign-in page.",
      "",
      url,
    ].join("\n"),
  );
}
