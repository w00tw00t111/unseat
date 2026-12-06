// The HR intake form: a no-login link (/intake/<token>) an admin hands to HR
// or to an MSP client, so they can ask for an onboarding or offboarding
// without an account.
//
// - The link's token is its only key. Only its SHA-256 hash is stored, so
//   the link is shown once, when it's made. Admins can revoke it.
// - A submission never starts anything. It becomes a *requested* runbook
//   (lib/services/runbooks.ts) on the default department; an agent reviews
//   it, picks a template and starts it.
// - Everything typed into the form is untrusted text (Rule 9): trimmed,
//   stripped of control characters, capped, and never shown back except in
//   the HR contact's own receipt.
// - The form never shows ticket data and never lists the install's
//   departments (the person's department is free text).
// - Rate limits live in rate_limits (Postgres, serverless-safe): failed
//   lookups per address, submissions per link and per address, and receipts
//   per HR address, so a leaked link can't flood tickets or anyone's inbox.
// - A hidden "website" field catches bots: filled in, the form says thanks
//   and nothing is created.

import { createHash, randomBytes } from "node:crypto";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getEmailAdapter, isEmailConfigured } from "@/lib/adapters/email";
import { systemActor, type Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { rateLimits, runbookIntakeLinks, runbookTemplates, users } from "@/lib/db/schema";
import { RUNBOOK_KINDS } from "@/lib/db/schema/enums";
import { NotFound, ValidationFailed } from "@/lib/errors";
import { normalizeAddress } from "@/lib/email/headers";
import { replyMessageId } from "@/lib/email/message-id";
import { withSubjectToken } from "@/lib/email/threading";
import { getSettings, writeAdminEvent } from "@/lib/settings";
import { atLocalTime } from "@/lib/runbooks/business-days";
import { getSupportSender } from "./messages";
import { loadSlaConfig } from "./sla-engine";
import { createRequested } from "./runbooks";
import { parseInput } from "./shared";

export type RunbookKind = (typeof RUNBOOK_KINDS)[number];

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

const TOKEN_PATTERN = /^ui_[A-Za-z0-9_-]{32}$/;

/** A new secret link token: "ui_" and 24 random bytes. */
function newToken(): string {
  return `ui_${randomBytes(24).toString("base64url")}`;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * The link's path. The settings page adds its own origin, so the link
 * matches the address admins (and so HR) actually use, on any deployment.
 */
export function intakePath(token: string): string {
  return `/intake/${token}`;
}

// ---------------------------------------------------------------------------
// Admin: making and revoking links
// ---------------------------------------------------------------------------

export type IntakeLinkDto = {
  id: string;
  name: string;
  kinds: RunbookKind[];
  defaultTemplateIds: Partial<Record<RunbookKind, string>>;
  revoked: boolean;
  lastUsedAt: string | null;
  createdAt: string;
  createdByName: string | null;
};

const Id = z.object({ id: z.uuid() });

export const CreateIntakeLinkInput = z.object({
  name: z.string().trim().min(1, "Give the link a name, like the company it's for").max(120, "Keep the name under 120 characters"),
  kinds: z.array(z.enum(RUNBOOK_KINDS)).min(1, "Allow at least one kind of request").max(RUNBOOK_KINDS.length),
  /** The template to suggest for each kind; the agent can still pick another. */
  defaultTemplateIds: z.partialRecord(z.enum(RUNBOOK_KINDS), z.uuid()).default({}),
});

function toDto(row: typeof runbookIntakeLinks.$inferSelect & { createdByName: string | null }): IntakeLinkDto {
  return {
    id: row.id,
    name: row.name,
    kinds: row.kinds.filter((k): k is RunbookKind => (RUNBOOK_KINDS as readonly string[]).includes(k)),
    defaultTemplateIds: row.defaultTemplateIds as IntakeLinkDto["defaultTemplateIds"],
    revoked: row.revokedAt !== null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    createdByName: row.createdByName,
  };
}

export async function listIntakeLinks(actor: Actor): Promise<IntakeLinkDto[]> {
  assertCan(actor, "runbook_intake.manage");
  const rows = await getDb()
    .select({ link: runbookIntakeLinks, createdByName: users.name })
    .from(runbookIntakeLinks)
    .leftJoin(users, eq(users.id, runbookIntakeLinks.createdBy))
    .orderBy(sql`${runbookIntakeLinks.revokedAt} is not null`, desc(runbookIntakeLinks.createdAt));
  return rows.map((r) => toDto({ ...r.link, createdByName: r.createdByName }));
}

/** Makes a link. The token (and so the link) is returned this once and never again. */
export async function createIntakeLink(
  actor: Actor,
  input: z.input<typeof CreateIntakeLinkInput>,
): Promise<{ link: IntakeLinkDto; token: string; path: string }> {
  assertCan(actor, "runbook_intake.manage");
  const data = parseInput(CreateIntakeLinkInput, input);
  const db = getDb();

  // A suggested template must exist, be live, and be of the kind it's suggested for.
  const suggested = Object.entries(data.defaultTemplateIds) as [RunbookKind, string][];
  if (suggested.length) {
    const rows = await db
      .select({ id: runbookTemplates.id, kind: runbookTemplates.kind, archivedAt: runbookTemplates.archivedAt })
      .from(runbookTemplates)
      .where(inArray(runbookTemplates.id, suggested.map(([, id]) => id)));
    const issues: Record<string, string> = {};
    for (const [kind, id] of suggested) {
      const row = rows.find((r) => r.id === id);
      if (!data.kinds.includes(kind)) issues[`defaultTemplateIds.${kind}`] = `This link doesn't take ${kind} requests`;
      else if (!row || row.kind !== kind) issues[`defaultTemplateIds.${kind}`] = `Pick an ${kind} template`;
      else if (row.archivedAt) issues[`defaultTemplateIds.${kind}`] = "That template is archived";
    }
    if (Object.keys(issues).length) throw new ValidationFailed(issues);
  }

  const token = newToken();
  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(runbookIntakeLinks)
      .values({ name: data.name, kinds: data.kinds, defaultTemplateIds: data.defaultTemplateIds, tokenHash: hashToken(token), createdBy: actor.type === "user" ? (actor.id ?? null) : null })
      .returning();
    // Never the token itself, not even in the audit log.
    await writeAdminEvent(tx, actor, {
      type: "runbook_intake_link_created",
      entity: "runbook_intake_link",
      entityId: created.id,
      newValue: { name: data.name, kinds: data.kinds, defaultTemplateIds: data.defaultTemplateIds },
    });
    return created;
  });
  let createdByName: string | null = null;
  if (actor.type === "user" && actor.id) {
    const [creator] = await db.select({ name: users.name }).from(users).where(eq(users.id, actor.id));
    createdByName = creator?.name ?? null;
  }
  return { link: toDto({ ...row, createdByName }), token, path: intakePath(token) };
}

/** Revokes a link: it stops working at once. There's no undo; make a new link instead. */
export async function revokeIntakeLink(actor: Actor, input: z.input<typeof Id>): Promise<void> {
  assertCan(actor, "runbook_intake.manage");
  const { id } = parseInput(Id, input);
  await getDb().transaction(async (tx) => {
    const [row] = await tx.select().from(runbookIntakeLinks).where(eq(runbookIntakeLinks.id, id)).limit(1);
    if (!row) throw new NotFound("There's no intake link with this id");
    if (row.revokedAt) return;
    await tx.update(runbookIntakeLinks).set({ revokedAt: new Date() }).where(eq(runbookIntakeLinks.id, id));
    await writeAdminEvent(tx, actor, { type: "runbook_intake_link_revoked", entity: "runbook_intake_link", entityId: id, meta: { name: row.name } });
  });
}

// ---------------------------------------------------------------------------
// Rate limits
// ---------------------------------------------------------------------------

/**
 * Per window. A real HR team sends a handful of requests a week, so these
 * only bite on abuse. Failed lookups count apart from working links, so a
 * guessing flood never blocks HR's real link.
 */
export const INTAKE_LIMITS = {
  /** Wrong, old or revoked links, per client address per minute (or overall without a trusted address). */
  failedPerAddress: { limit: 20, seconds: 60 },
  failedOverall: { limit: 120, seconds: 60 },
  /** Opening a working link, per link per minute. */
  viewsPerLink: { limit: 60, seconds: 60 },
  /** Submissions per link per hour, and per client address per hour. */
  submitsPerLink: { limit: 30, seconds: 3600 },
  submitsPerAddress: { limit: 10, seconds: 3600 },
  /** Receipts to one HR address per hour; past it the request is kept, the email skipped. */
  receiptsPerAddress: { limit: 5, seconds: 3600 },
} as const;

/** Counts one hit against a bucket and says whether it's still under the limit. */
async function underLimit(key: string, { limit, seconds }: { limit: number; seconds: number }): Promise<boolean> {
  const window = sql.raw(`interval '${Math.floor(seconds)} seconds'`);
  const [row] = await getDb()
    .insert(rateLimits)
    .values({ key, count: 1, windowStart: new Date() })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${rateLimits.windowStart} < now() - ${window} then 1 else ${rateLimits.count} + 1 end`,
        windowStart: sql`case when ${rateLimits.windowStart} < now() - ${window} then now() else ${rateLimits.windowStart} end`,
      },
    })
    .returning({ count: rateLimits.count });
  return row.count <= limit;
}

/** Hashes an address for a bucket key, so rate_limits never holds an email address. */
const keyPart = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

type LiveLink = { id: string; hash: string; name: string; kinds: RunbookKind[]; defaultTemplateIds: Partial<Record<RunbookKind, string>> };

async function lookUp(token: string): Promise<LiveLink | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const hash = hashToken(token);
  const [row] = await getDb().select().from(runbookIntakeLinks).where(eq(runbookIntakeLinks.tokenHash, hash)).limit(1);
  if (!row || row.revokedAt) return null;
  const { kinds, defaultTemplateIds, name } = toDto({ ...row, createdByName: null });
  return { id: row.id, hash, name, kinds, defaultTemplateIds };
}

/** Counts a failed lookup; says whether this client may still try. */
async function failedLookup(clientIp: string | null): Promise<boolean> {
  return clientIp
    ? underLimit(`intake:failed:${keyPart(clientIp)}`, INTAKE_LIMITS.failedPerAddress)
    : underLimit("intake:failed", INTAKE_LIMITS.failedOverall);
}

// ---------------------------------------------------------------------------
// Public: opening the form
// ---------------------------------------------------------------------------

/** What the public page may show: the help desk's name and which kinds this link takes. Nothing else. */
export type IntakeForm = { helpdeskName: string; kinds: RunbookKind[] };

export type OpenedIntake = { status: "ok"; form: IntakeForm } | { status: "not_found" } | { status: "rate_limited" };

/**
 * Opens a link for the public page. `clientIp` must come only from the
 * proxy's own header (lib/auth/client-ip.ts); null when the install has none.
 */
export async function openIntakeLink(token: string, clientIp: string | null): Promise<OpenedIntake> {
  const link = await lookUp(token);
  if (!link) return (await failedLookup(clientIp)) ? { status: "not_found" } : { status: "rate_limited" };
  if (!(await underLimit(`intake:view:${link.hash}`, INTAKE_LIMITS.viewsPerLink))) return { status: "rate_limited" };
  const { org, branding } = await getSettings(["org", "branding"]);
  return { status: "ok", form: { helpdeskName: branding.helpdeskName || org.name || "IT support", kinds: link.kinds } };
}

// ---------------------------------------------------------------------------
// Public: submitting the form
// ---------------------------------------------------------------------------

/** Control characters (except tab and line ends) and invisible direction marks. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩﻿]/g;

/** One line of untrusted text: cleaned, spaces collapsed, capped; empty becomes undefined. */
const line = (max: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v ?? "").replace(CONTROL, "").replace(/\s+/g, " ").trim())
    .pipe(z.string().max(max, `Keep this under ${max} characters`))
    .transform((v) => v || undefined);

/** A few lines of untrusted text: cleaned, line ends kept (at most two in a row), capped. */
const block = (max: number) =>
  z
    .string()
    .optional()
    .transform((v) =>
      (v ?? "")
        .replace(/\r\n?/g, "\n")
        .replace(CONTROL, "")
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim(),
    )
    .pipe(z.string().max(max, `Keep this under ${max} characters`))
    .transform((v) => v || undefined);

const email = (message: string) =>
  z
    .string()
    .optional()
    .transform((v) => (v ?? "").trim().toLowerCase())
    .pipe(z.union([z.literal(""), z.email(message).max(254)]))
    .transform((v) => v || undefined);

const required = <T>(schema: z.ZodType<T | undefined>, message: string) => schema.refine((v) => v !== undefined, message) as z.ZodType<T>;

/** The form as posted. Every value arrives as text (or not at all). */
export const IntakeSubmission = z
  .object({
    kind: z.enum(RUNBOOK_KINDS, "Choose onboarding or offboarding"),
    name: required(line(120), "Enter the person's name"),
    title: line(120),
    department: line(120),
    managerName: line(120),
    managerEmail: email("Enter the manager's email address, like sam@company.com"),
    location: line(120),
    employmentType: line(60),
    /** Start date (onboarding) or last working day (offboarding). */
    date: z.iso.date("Enter the date"),
    /** Offboarding only: the local time access ends on the last day. */
    cutoffTime: z
      .string()
      .optional()
      .transform((v) => v?.trim() || undefined)
      .pipe(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 17:00").optional()),
    personalEmail: email("Enter a personal email address, like ari@example.com"),
    equipment: block(1000),
    notes: block(2000),
    hrName: required(line(120), "Enter your name"),
    hrEmail: required(email("Enter your work email address"), "Enter your work email address"),
    /** The honeypot: hidden from people, filled in by bots. */
    website: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    // Not years out, not long past: a typo in the year gets caught here.
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    if (v.date < day(-60)) ctx.addIssue({ code: "custom", path: ["date"], message: "That date is more than 60 days ago" });
    if (v.date > day(400)) ctx.addIssue({ code: "custom", path: ["date"], message: "That date is more than a year away" });
  });
export type IntakeSubmissionInput = z.input<typeof IntakeSubmission>;

export type SubmitResult =
  | { status: "ok"; receiptSent: boolean }
  | { status: "invalid"; issues: Record<string, string> }
  | { status: "not_found" }
  | { status: "rate_limited" };

/**
 * Takes a form submission: checks the link and the limits, cleans every
 * value, creates the requested runbook, and emails the HR contact a receipt.
 */
export async function submitIntake(token: string, clientIp: string | null, input: unknown): Promise<SubmitResult> {
  const link = await lookUp(token);
  if (!link) return (await failedLookup(clientIp)) ? { status: "not_found" } : { status: "rate_limited" };

  // The honeypot: look like success, create nothing, send nothing.
  const website = (input as { website?: unknown } | null)?.website;
  if (typeof website === "string" && website.trim() !== "") return { status: "ok", receiptSent: false };

  const parsed = IntakeSubmission.safeParse(input);
  if (!parsed.success) {
    const issues: Record<string, string> = {};
    for (const issue of parsed.error.issues) issues[issue.path.join(".") || "_"] ??= issue.message;
    return { status: "invalid", issues };
  }
  const form = parsed.data;
  if (!link.kinds.includes(form.kind)) return { status: "invalid", issues: { kind: `This link doesn't take ${form.kind} requests` } };
  if (form.kind === "offboarding" && !form.cutoffTime) return { status: "invalid", issues: { cutoffTime: "Enter the time access should end" } };

  // Counted only for real attempts, after the cheap checks.
  const underLink = await underLimit(`intake:submit:${link.hash}`, INTAKE_LIMITS.submitsPerLink);
  const underAddress = clientIp ? await underLimit(`intake:submit-ip:${keyPart(clientIp)}`, INTAKE_LIMITS.submitsPerAddress) : true;
  if (!underLink || !underAddress) return { status: "rate_limited" };

  const sender = await getSupportSender();
  // Never send mail to ourselves (a loop), and never take our own address as the HR contact.
  if (sender.allAddresses.includes(normalizeAddress(form.hrEmail).replace(/\+[^@]*@/, "@"))) {
    return { status: "invalid", issues: { hrEmail: "Use your own email address, not the help desk's" } };
  }

  const created = await createRequested(systemActor(), {
    kind: form.kind,
    subject: {
      name: form.name,
      title: form.title,
      department: form.department,
      managerName: form.managerName,
      managerEmail: form.managerEmail,
      location: form.location,
      employmentType: form.employmentType,
      // A leaver keeps their work address; only a joiner's personal address is useful.
      personalEmail: form.kind === "onboarding" ? form.personalEmail : undefined,
      equipment: form.equipment,
      notes: form.notes,
    },
    anchorDate: form.date,
    // The cut-off is a time on the last day, on the help desk's business calendar (the one runbook due dates use).
    cutoffAt: form.kind === "offboarding" && form.cutoffTime ? (await cutoffInstant(form.date, form.cutoffTime)).toISOString() : undefined,
    hrContact: { name: form.hrName, email: form.hrEmail },
    intakeLinkId: link.id,
    templateId: link.defaultTemplateIds[form.kind],
  });
  await getDb().update(runbookIntakeLinks).set({ lastUsedAt: new Date() }).where(eq(runbookIntakeLinks.id, link.id));

  const receiptSent = await sendReceipt({ ...form, number: created.number, sender });
  return { status: "ok", receiptSent };
}

/** The instant the business calendar's clock shows `time` on `date`. */
async function cutoffInstant(date: string, time: string): Promise<Date> {
  const calendar = (await loadSlaConfig(getDb())).fallbackCalendar.calendar;
  return atLocalTime(date, time, calendar);
}

/**
 * The HR contact's receipt. Kept short on purpose: the address came from an
 * unauthenticated form, so the email echoes only the person's name and the
 * date, never the notes, and is capped per address. A failure is logged
 * (without the address) and never fails the submission: the request is
 * already safe in the help desk.
 */
async function sendReceipt(input: {
  kind: RunbookKind;
  name: string;
  date: string;
  cutoffTime?: string;
  hrName: string;
  hrEmail: string;
  number: number;
  sender: Awaited<ReturnType<typeof getSupportSender>>;
}): Promise<boolean> {
  if (!isEmailConfigured()) return false;
  if (!(await underLimit(`intake:receipt:${keyPart(input.hrEmail)}`, INTAKE_LIMITS.receiptsPerAddress))) return false;
  const what = input.kind === "onboarding" ? "onboarding" : "offboarding";
  const when =
    input.kind === "onboarding"
      ? `Start date: ${input.date}`
      : `Last working day: ${input.date}${input.cutoffTime ? `, access ends at ${input.cutoffTime}` : ""}`;
  const text = [
    `Hi ${input.hrName},`,
    "",
    `${input.sender.name} has your ${what} request for ${input.name}.`,
    when,
    "",
    "Someone on the team will review it and set up the steps. Reply to this email if anything changes; your reply goes to the same request.",
    "",
    "--",
    `Didn't send this? Reply and tell us, and we'll look into it.`,
  ].join("\n");
  try {
    await getEmailAdapter().send({
      from: { address: input.sender.address, name: input.sender.name },
      to: [{ address: input.hrEmail, name: input.hrName }],
      subject: withSubjectToken(`We've received your ${what} request for ${input.name}`, input.number),
      text,
      messageId: replyMessageId(input.number, input.sender.domain),
      autoSubmitted: "auto-generated",
    });
    return true;
  } catch (err) {
    console.error(`[intake] receipt for #${input.number} not sent:`, err instanceof Error ? err.message : "unknown error");
    return false;
  }
}
