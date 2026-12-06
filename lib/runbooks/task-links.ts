// Emailed one-task links for people without a login (HR, a manager,
// facilities, finance). Pure helpers; lib/services/runbook-tasks.ts uses them.
//
// The secret in a link is never stored. It is worked out from the link's row
// id and APP_SECRET (an HMAC), and only its SHA-256 hash is kept in
// runbook_task_tokens.token_hash. So:
// - the email job can be retried: it works the same secret out again from
//   the row id, instead of keeping the secret in the job's payload;
// - someone who reads the database still can't open a link;
// - changing APP_SECRET makes every link already sent stop working.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { addBusinessDays, type LocalDate } from "./business-days";
import type { BusinessCalendar } from "@/lib/sla/calendar";

/** A link stops working this long after it was sent, even if the task is still open. */
export const LINK_LIFETIME_DAYS = 30;

/** A stakeholder's link goes out this many business days before the task is due (or at once when it's closer). */
export const NOTICE_BUSINESS_DAYS = 5;

/** The secret for one link row. base64url, 43 characters (256 bits). */
export function linkSecret(tokenId: string, appSecret: string): string {
  return createHmac("sha256", appSecret).update(`runbook-task-link:${tokenId}`).digest("base64url");
}

/** What the database keeps: the SHA-256 of the secret, hex. */
export function hashLinkSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** A link secret has exactly this shape; anything else is refused before touching the database. */
export function looksLikeLinkSecret(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** Compares two hex hashes without leaking where they differ. */
export function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

export function linkExpiresAt(sentAt: Date): Date {
  return new Date(sentAt.getTime() + LINK_LIFETIME_DAYS * 24 * 60 * 60 * 1000);
}

/** The calendar day an instant falls on in a time zone, as "YYYY-MM-DD". */
export function localDateOf(instant: Date, timeZone: string): LocalDate {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

/**
 * Whether a stakeholder's link should go out now: from the start of the
 * business day NOTICE_BUSINESS_DAYS before the due day (in the calendar's
 * zone). A task with no due date goes out at once.
 */
export function noticeWindowOpen(now: Date, dueAt: Date | null, calendar: BusinessCalendar): boolean {
  if (!dueAt) return true;
  const firstDay = addBusinessDays(localDateOf(dueAt, calendar.timezone), -NOTICE_BUSINESS_DAYS, calendar);
  return localDateOf(now, calendar.timezone) >= firstDay;
}

/**
 * Confidential runbooks (a leaver who doesn't know yet) send no links before
 * the cut-off: an email to a manager or facilities could tip them off.
 */
export function confidentialHold(now: Date, runbook: { confidential: boolean; cutoffAt: Date | null }): boolean {
  return runbook.confidential && runbook.cutoffAt !== null && now < runbook.cutoffAt;
}
