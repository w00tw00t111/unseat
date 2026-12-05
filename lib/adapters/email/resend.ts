// Resend email driver: sends mail and reads the inbound webhook.
//
// Inbound flow (checked against Resend's docs on 2026-12-05):
// 1. Resend POSTs an `email.received` event signed with Svix headers
//    (svix-id, svix-timestamp, svix-signature). We verify the signature on the
//    raw body; the check also rejects requests older than 5 minutes (replays).
// 2. The webhook only carries metadata, so we fetch the email by id. Its
//    `raw.download_url` gives the original .eml, which we parse ourselves:
//    that keeps every header we need for threading and loop protection, and
//    gives us the file to store for audit.
// 3. SPF/DKIM/DMARC come from Resend's `authentication` object (results from
//    its receiving server), which is more trustworthy than message headers.

import { Resend } from "resend";
import { normalizeAddress, normalizeMessageId, parseAddressList, parseMessageIdList } from "@/lib/email/headers";
import { parseEml } from "@/lib/email/parse-eml";
import { normalizeContentId } from "@/lib/email/sanitize";
import { EmailNotConfigured, IgnoredWebhookEvent, InvalidWebhook } from "./errors";
import { formatAddress, outboundHeaders } from "./format";
import type { EmailAdapter, InboundAttachment, InboundEmail } from "./types";

type Verdict = "pass" | "fail" | "none" | undefined;

/** Resend reports pass | fail | gray | processing_failed | unknown. Only pass and fail mean anything. */
function verdict(value: unknown): Verdict {
  if (value === "pass") return "pass";
  if (value === "fail") return "fail";
  return undefined;
}

/** Received email as returned by GET /emails/receiving/{id}, read defensively. */
type ReceivedEmail = {
  id: string;
  from: string;
  to: string[];
  cc: string[] | null;
  subject: string;
  html: string | null;
  text: string | null;
  headers: Record<string, string> | null;
  message_id: string;
  raw?: { download_url: string } | null;
  authentication?: { spf?: string; dkim?: string; dmarc?: string } | null;
};

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export function createResendEmailAdapter(apiKey = process.env.RESEND_API_KEY): EmailAdapter {
  const client = () => {
    if (!apiKey) throw new EmailNotConfigured();
    return new Resend(apiKey);
  };

  return {
    async send(msg) {
      const { data, error } = await client().emails.send({
        from: formatAddress(msg.from),
        to: msg.to.map(formatAddress),
        cc: msg.cc?.length ? msg.cc.map(formatAddress) : undefined,
        replyTo: msg.replyTo ? formatAddress(msg.replyTo) : undefined,
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
        headers: outboundHeaders(msg),
        // contentId makes a file inline (shown by <img src="cid:...">); the rest are ordinary attachments.
        attachments: msg.attachments?.length
          ? msg.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType, contentId: a.contentId }))
          : undefined,
      },
      // Our Message-ID is unique per email, so a retried send isn't delivered twice.
      { idempotencyKey: msg.messageId });
      if (error || !data) throw new Error(`Resend send failed: ${error?.message ?? "no response"}`);
      return { messageId: msg.messageId, providerId: data.id ?? null };
    },

    async parseInbound(req) {
      const secret = process.env.RESEND_WEBHOOK_SECRET;
      if (!secret) throw new InvalidWebhook("RESEND_WEBHOOK_SECRET is not set");

      const payload = await req.text();
      const id = req.headers.get("svix-id") ?? req.headers.get("webhook-id");
      const timestamp = req.headers.get("svix-timestamp") ?? req.headers.get("webhook-timestamp");
      const signature = req.headers.get("svix-signature") ?? req.headers.get("webhook-signature");
      if (!id || !timestamp || !signature) throw new InvalidWebhook("Missing signature headers");

      let event: { type: string; data?: { email_id?: string } };
      try {
        event = client().webhooks.verify({ payload, headers: { id, timestamp, signature }, webhookSecret: secret }) as typeof event;
      } catch {
        throw new InvalidWebhook();
      }

      if (event.type !== "email.received" || !event.data?.email_id) throw new IgnoredWebhookEvent(event.type);
      return fetchReceivedEmail(client(), event.data.email_id);
    },
  };
}

async function fetchReceivedEmail(resend: Resend, emailId: string): Promise<InboundEmail> {
  const { data, error } = await resend.emails.receiving.get(emailId);
  if (error || !data) throw new Error(`Could not fetch received email ${emailId}: ${error?.message ?? "not found"}`);
  const email = data as unknown as ReceivedEmail;

  const auth = {
    spf: verdict(email.authentication?.spf),
    dkim: verdict(email.authentication?.dkim),
    dmarc: verdict(email.authentication?.dmarc),
  };

  // Preferred path: parse the original message.
  if (email.raw?.download_url) {
    const parsed = await parseEml(await download(email.raw.download_url));
    return { ...parsed, messageId: parsed.messageId || normalizeMessageId(email.message_id) || "", auth };
  }

  // Fallback: build from the JSON fields and download attachments one by one.
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(email.headers ?? {})) headers[key.toLowerCase()] = value;
  const attachments: InboundAttachment[] = [];
  const list = await resend.emails.receiving.attachments.list({ emailId });
  for (const item of list.data?.data ?? []) {
    const content = await download(item.download_url);
    attachments.push({
      filename: item.filename ?? "attachment",
      contentType: item.content_type,
      size: content.length,
      content,
      contentId: item.content_id ? normalizeContentId(item.content_id) : null,
      disposition: item.content_disposition === "inline" || item.content_disposition === "attachment" ? item.content_disposition : null,
    });
  }
  const from = parseAddressList(email.from)[0] ?? { address: normalizeAddress(email.from) };

  return {
    messageId: normalizeMessageId(email.message_id) ?? "",
    inReplyTo: parseMessageIdList(headers["in-reply-to"])[0] ?? null,
    references: parseMessageIdList(headers["references"]),
    from,
    to: parseAddressList(email.to),
    cc: parseAddressList(email.cc ?? []),
    subject: email.subject ?? "",
    text: email.text ?? "",
    html: email.html,
    headers,
    auth,
    attachments,
    raw: null,
  };
}
