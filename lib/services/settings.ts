// Settings service: the organisation, support address and branding shown in
// /settings/general. (AI settings live in lib/services/ai.ts.)
//
// The support address is stored as the default row in `mailboxes`, because
// email intake and outbound mail read it from there. Every change is written
// to admin_events with the old and new values.

import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import { mailboxes } from "@/lib/db/schema";
import { getSettings, setSetting, writeAdminEvent } from "@/lib/settings";
import { parseInput } from "./shared";

/** True when the runtime knows this IANA time zone, e.g. "Europe/London". */
export function isValidTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const TimezoneSchema = z.string().refine(isValidTimezone, "Choose a time zone from the list.");

/** An email address, or empty for "not set yet". */
const OptionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => v || null)
  .pipe(z.email("Enter a valid email address.").nullable());

export const UpdateGeneralInput = z.object({
  orgName: z.string().trim().min(1, "Enter your organisation's name.").max(120),
  supportAddress: OptionalEmail,
  timezone: TimezoneSchema,
  /** Shown in the header and on emails; empty means "use the organisation name". */
  helpdeskName: z
    .string()
    .trim()
    .max(120)
    .transform((v) => v || null),
});

export type GeneralSettings = {
  orgName: string;
  supportAddress: string | null;
  timezone: string;
  helpdeskName: string | null;
};

type Tx = Pick<Db, "select" | "insert" | "update">;

async function readGeneral(db: Tx): Promise<GeneralSettings> {
  const { org, branding } = await getSettings(["org", "branding"], db);
  const boxes = await db.select().from(mailboxes).where(eq(mailboxes.isDefault, true)).limit(1);
  return {
    orgName: org.name,
    supportAddress: boxes[0]?.address ?? org.supportAddress ?? null,
    timezone: org.timezone,
    helpdeskName: branding.helpdeskName,
  };
}

/**
 * Points the default mailbox at `address` (creates it the first time). Used
 * by /settings/general and by /setup.
 */
export async function saveDefaultMailbox(db: Tx, address: string | null, displayName: string | null): Promise<void> {
  if (!address) return; // nothing to point at yet; senders fall back to env/defaults
  const current = await db.select().from(mailboxes).where(eq(mailboxes.isDefault, true)).limit(1);
  if (current[0]) {
    await db.update(mailboxes).set({ address, displayName }).where(eq(mailboxes.id, current[0].id));
    return;
  }
  await db
    .insert(mailboxes)
    .values({ address, displayName, isDefault: true })
    // A non-default row with this address already exists: make it the default.
    .onConflictDoUpdate({ target: mailboxes.address, set: { isDefault: true, displayName } });
}

export async function getGeneral(actor: Actor): Promise<GeneralSettings> {
  assertCan(actor, "settings.manage");
  return readGeneral(getDb());
}

export async function updateGeneral(actor: Actor, input: z.input<typeof UpdateGeneralInput>): Promise<GeneralSettings> {
  assertCan(actor, "settings.manage");
  const data = parseInput(UpdateGeneralInput, input);

  return getDb().transaction(async (tx) => {
    const before = await readGeneral(tx);
    const { org } = await getSettings(["org"], tx);
    await setSetting("org", { ...org, name: data.orgName, timezone: data.timezone }, tx);
    await setSetting("branding", { helpdeskName: data.helpdeskName }, tx);
    await saveDefaultMailbox(tx, data.supportAddress, data.helpdeskName ?? data.orgName);
    const after = await readGeneral(tx);
    await writeAdminEvent(tx, actor, {
      type: "settings_updated",
      entity: "settings",
      entityId: "general",
      oldValue: before,
      newValue: after,
    });
    return after;
  });
}
