// Turn a raw email (.eml, RFC 5322) into our InboundEmail shape.
//
// Both inbound paths end here: the Resend webhook downloads the raw message,
// and /api/dev/inbound accepts one directly. One parser means local tests
// exercise exactly the code production runs. postal-mime does the MIME work
// (multipart bodies, encodings, character sets), which is far too fiddly to
// hand-write.

import PostalMime, { type Address } from "postal-mime";
import type { EmailAddress, InboundAttachment, InboundEmail } from "@/lib/adapters/email/types";
import { normalizeAddress, normalizeMessageId, parseAuthenticationResults, parseMessageIdList } from "./headers";
import { normalizeContentId } from "./sanitize";

/** postal-mime groups addresses ("Team: a@x, b@y;"); flatten them into a list. */
function toAddresses(list: Address[] | Address | undefined): EmailAddress[] {
  if (!list) return [];
  const items = Array.isArray(list) ? list : [list];
  const out: EmailAddress[] = [];
  for (const item of items) {
    const mailboxes = item.group ?? [item];
    for (const box of mailboxes) {
      if (!box.address) continue;
      out.push(box.name ? { address: normalizeAddress(box.address), name: box.name } : { address: normalizeAddress(box.address) });
    }
  }
  return out;
}

function toBuffer(content: ArrayBuffer | Uint8Array | string): Buffer {
  if (typeof content === "string") return Buffer.from(content, "utf8");
  return Buffer.from(content instanceof ArrayBuffer ? new Uint8Array(content) : content);
}

export async function parseEml(raw: Buffer | string): Promise<InboundEmail> {
  const rawBuffer = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
  const email = await PostalMime.parse(rawBuffer, { attachmentEncoding: "arraybuffer" });

  // Keep the first value of each header, lower-cased, for auto-reply checks.
  // "First" matters for Authentication-Results: the top one was added by our
  // own receiving server; lower ones could have been written by the sender.
  const headers: Record<string, string> = {};
  for (const header of email.headers) {
    if (!(header.key in headers)) headers[header.key] = header.value;
  }

  const attachments: InboundAttachment[] = email.attachments.map((attachment, index) => {
    const content = toBuffer(attachment.content);
    return {
      filename: attachment.filename || `attachment-${index + 1}`,
      contentType: attachment.mimeType || "application/octet-stream",
      size: content.length,
      content,
      contentId: attachment.contentId ? normalizeContentId(attachment.contentId) : null,
      disposition: attachment.disposition,
    };
  });

  const from = toAddresses(email.from)[0] ?? { address: "" };
  // A message without a Message-ID can't be deduped by the provider's id, so
  // we fall back to a stable id built from its content (see intake).
  const messageId = normalizeMessageId(email.messageId) ?? "";

  return {
    messageId,
    inReplyTo: parseMessageIdList(email.inReplyTo)[0] ?? null,
    references: parseMessageIdList(email.references),
    from,
    to: toAddresses(email.to),
    cc: toAddresses(email.cc),
    subject: email.subject?.trim() ?? "",
    text: email.text ?? "",
    html: email.html ?? null,
    headers,
    auth: parseAuthenticationResults(headers["authentication-results"]),
    attachments,
    raw: rawBuffer,
  };
}
