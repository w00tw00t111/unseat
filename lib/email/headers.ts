// Small, pure helpers for email headers.
//
// Email headers are untrusted text typed by anyone on the internet, so these
// functions never throw: bad input becomes an empty list or null.

import type { EmailAddress } from "@/lib/adapters/email/types";

/**
 * Normalize a Message-ID to one stored form: trimmed and wrapped in <>.
 * Mail clients are inconsistent about the angle brackets, and threading only
 * works if we compare the same shape every time.
 */
export function normalizeMessageId(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/^<+|>+$/g, "").trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  return `<${trimmed}>`;
}

/**
 * Pull every <message-id> out of an In-Reply-To or References header.
 * Those headers hold a space-separated list like "<a@x> <b@y>".
 */
export function parseMessageIdList(value: string | string[] | null | undefined): string[] {
  if (!value) return [];
  const text = Array.isArray(value) ? value.join(" ") : value;
  const found = text.match(/<[^<>\s]+>/g) ?? [];
  // Some clients omit the brackets on a single id.
  if (found.length === 0) {
    const single = normalizeMessageId(text);
    return single ? [single] : [];
  }
  return [...new Set(found.map((id) => normalizeMessageId(id)).filter((id): id is string => id !== null))];
}

/** Lower-case and trim an email address so "Ann@Acme.example " matches "ann@acme.example". */
export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}

/**
 * Parse one address like `"Ann Lee" <ann@acme.example>` or `ann@acme.example`.
 * Returns null when there is no usable address.
 */
export function parseAddress(value: string | null | undefined): EmailAddress | null {
  if (!value) return null;
  const angle = value.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  const rawAddress = angle ? angle[2] : value;
  const address = normalizeAddress(rawAddress);
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) return null;
  const name = angle?.[1]?.replace(/^"|"$/g, "").trim();
  return name ? { address, name } : { address };
}

/** Parse a comma-separated address list. Commas inside quoted names are respected. */
export function parseAddressList(value: string | string[] | null | undefined): EmailAddress[] {
  if (!value) return [];
  const text = Array.isArray(value) ? value.join(",") : value;
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  for (const char of text) {
    if (char === '"') inQuotes = !inQuotes;
    if (char === "," && !inQuotes) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map(parseAddress).filter((a): a is EmailAddress => a !== null);
}

/** The domain part of an address, lower-cased ("acme.example"). */
export function domainOf(address: string): string {
  return normalizeAddress(address).split("@")[1] ?? "";
}
