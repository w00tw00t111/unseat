// Typed read/write for the `settings` table, plus the admin audit helper.
//
// Services call these; pages and components go through a service. Values are
// checked against the zod schema in ./registry.ts on the way in and out, so a
// typo or an old shape can't leak into the app.

import "server-only";
import { eq, inArray } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import { getDb, type Db } from "@/lib/db/client";
import { adminEvents, settings } from "@/lib/db/schema";
import type { ADMIN_EVENT_ENTITIES } from "@/lib/db/schema/enums";
import { SETTINGS, type SettingKey, type SettingValue } from "./registry";

export { SETTINGS, type SettingKey, type SettingValue } from "./registry";

/** A database handle or an open transaction. */
type DbOrTx = Pick<Db, "select" | "insert">;

function parseOrDefault<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> {
  const def = SETTINGS[key];
  if (raw === undefined) return def.default as SettingValue<K>;
  const parsed = def.schema.safeParse(raw);
  if (parsed.success) return parsed.data as SettingValue<K>;
  // A stored value with an old or broken shape shouldn't take the app down.
  // Fall back to the default and say so in the server log.
  console.warn(`settings: stored "${key}" doesn't match its schema; using the default`);
  return def.default as SettingValue<K>;
}

/** Reads one setting, or its default if it was never saved. */
export async function getSetting<K extends SettingKey>(key: K, db: DbOrTx = getDb()): Promise<SettingValue<K>> {
  const rows = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).limit(1);
  return parseOrDefault(key, rows[0]?.value);
}

/** Reads several settings in one query. */
export async function getSettings<K extends SettingKey>(
  keys: K[],
  db: DbOrTx = getDb(),
): Promise<{ [P in K]: SettingValue<P> }> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, keys));
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const result = {} as { [P in K]: SettingValue<P> };
  for (const key of keys) result[key] = parseOrDefault(key, byKey.get(key));
  return result;
}

/** The organisation's name for emails and headers, or "Support" before setup. */
export async function getOrgName(db: DbOrTx = getDb()): Promise<string> {
  const org = await getSetting("org", db);
  return org.name.trim() || "Support";
}

/**
 * Saves one setting (insert or replace). Validates first, so a bad value is
 * never stored. Pass a transaction to save it together with an audit event:
 * every caller (a service) must also call writeAdminEvent in that transaction.
 */
export async function setSetting<K extends SettingKey>(
  key: K,
  value: SettingValue<K>,
  db: DbOrTx = getDb(),
): Promise<void> {
  const checked = SETTINGS[key].schema.parse(value);
  await db
    .insert(settings)
    .values({ key, value: checked })
    .onConflictDoUpdate({ target: settings.key, set: { value: checked, updatedAt: new Date() } });
}

export type AdminEventInput = {
  /** What happened, e.g. "settings_updated", "user_invited", "role_changed". */
  type: string;
  entity: (typeof ADMIN_EVENT_ENTITIES)[number];
  entityId?: string | null;
  /** Never put secrets here. For a secret, record { changed: true } instead. */
  oldValue?: unknown;
  newValue?: unknown;
  meta?: Record<string, unknown>;
};

/** Appends a row to the admin audit log (prod spec Section 14). */
export async function writeAdminEvent(db: Pick<Db, "insert">, actor: Actor, event: AdminEventInput): Promise<void> {
  await db.insert(adminEvents).values({
    type: event.type,
    actorType: actor.type,
    actorId: actor.id,
    entity: event.entity,
    entityId: event.entityId ?? null,
    oldValue: event.oldValue ?? null,
    newValue: event.newValue ?? null,
    meta: event.meta ?? {},
  });
}
