// Read a fake inbound email from /api/dev/inbound.
//
// Accepts either a raw email (Content-Type: message/rfc822, or text/plain that
// looks like one) or a small JSON object, so tests and demos can send mail
// without a tunnel. Both are turned into InboundEmail by the same parser
// production uses.

import { z } from "zod";
import { parseEml } from "@/lib/email/parse-eml";
import { ValidationFailed } from "@/lib/errors";
import type { InboundEmail } from "./types";

const Address = z.union([
  z.string().min(3),
  z.object({ address: z.string().email(), name: z.string().optional() }),
]);

/** The JSON shape. Only `from` is required. */
export const DevInboundJson = z.object({
  from: Address,
  to: z.array(Address).or(Address).optional(),
  cc: z.array(Address).or(Address).optional(),
  subject: z.string().default(""),
  text: z.string().default(""),
  html: z.string().optional(),
  messageId: z.string().optional(),
  inReplyTo: z.string().optional(),
  references: z.array(z.string()).or(z.string()).optional(),
  /** Extra headers, e.g. { "Auto-Submitted": "auto-replied" } to test loop protection. */
  headers: z.record(z.string(), z.string()).optional(),
  /** Files. With contentId a file is inline: the HTML shows it as <img src="cid:...">. */
  attachments: z
    .array(
      z.object({
        filename: z.string().min(1),
        contentType: z.string().min(3),
        contentBase64: z.string(),
        contentId: z.string().optional(),
      }),
    )
    .max(20)
    .optional(),
});
export type DevInboundJson = z.infer<typeof DevInboundJson>;

function addressHeader(value: z.infer<typeof Address> | z.infer<typeof Address>[] | undefined): string | null {
  if (!value) return null;
  const list = Array.isArray(value) ? value : [value];
  return list.map((a) => (typeof a === "string" ? a : a.name ? `"${a.name}" <${a.address}>` : a.address)).join(", ");
}

/** Strip CR/LF so a JSON value can't inject extra headers into the built message. */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

/** Build a minimal RFC 5322 message from the JSON shape. */
export function buildEml(input: DevInboundJson): string {
  const headers: string[] = [];
  const add = (name: string, value: string | null | undefined) => {
    if (value) headers.push(`${name}: ${oneLine(value)}`);
  };
  add("From", addressHeader(input.from));
  add("To", addressHeader(input.to) ?? "support@localhost");
  add("Cc", addressHeader(input.cc));
  add("Subject", input.subject);
  add("Date", new Date().toUTCString());
  add("Message-ID", input.messageId ?? `<dev-${crypto.randomUUID()}@localhost>`);
  add("In-Reply-To", input.inReplyTo);
  add("References", Array.isArray(input.references) ? input.references.join(" ") : input.references);
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (/^[A-Za-z0-9-]+$/.test(name)) add(name, value);
  }
  headers.push("MIME-Version: 1.0");

  const body = bodyPart(input);
  if (!input.attachments?.length) return `${[...headers, ...body.headers].join("\r\n")}\r\n\r\n${body.content}\r\n`;

  // With files: multipart/mixed holding the body, then each file.
  const boundary = `unseat-mixed-${crypto.randomUUID()}`;
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  const parts = [`--${boundary}`, ...body.headers, "", body.content];
  for (const file of input.attachments) {
    const name = oneLine(file.filename).replace(/"/g, "");
    parts.push(
      `--${boundary}`,
      `Content-Type: ${oneLine(file.contentType)}; name="${name}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: ${file.contentId ? "inline" : "attachment"}; filename="${name}"`,
      ...(file.contentId ? [`Content-ID: <${oneLine(file.contentId).replace(/[<>]/g, "")}>`] : []),
      "",
      (file.contentBase64.replace(/\s+/g, "").match(/.{1,76}/g) ?? []).join("\r\n"),
    );
  }
  parts.push(`--${boundary}--`);
  return `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}\r\n`;
}

/** The text (and HTML) body: its own headers and content. */
function bodyPart(input: DevInboundJson): { headers: string[]; content: string } {
  if (!input.html) return { headers: ["Content-Type: text/plain; charset=utf-8"], content: input.text };
  const boundary = `unseat-${crypto.randomUUID()}`;
  const content = [
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    input.text,
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "",
    input.html,
    `--${boundary}--`,
  ].join("\r\n");
  return { headers: [`Content-Type: multipart/alternative; boundary="${boundary}"`], content };
}

export async function parseDevInbound(req: Request): Promise<InboundEmail> {
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const parsed = DevInboundJson.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      const issues: Record<string, string> = {};
      for (const issue of parsed.error.issues) issues[issue.path.join(".") || "_"] = issue.message;
      throw new ValidationFailed(issues);
    }
    return parseEml(buildEml(parsed.data));
  }
  // Anything else is treated as a raw .eml file.
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length === 0) throw new ValidationFailed({ _: "Send JSON or a raw .eml body" });
  return parseEml(raw);
}
