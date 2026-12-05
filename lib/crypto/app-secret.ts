// Where the app's master secret comes from (prod spec Section 14, D14).
//
// 1. APP_SECRET env var: the normal, recommended case.
// 2. No APP_SECRET: a random 32-byte secret is generated once and stored in
//    the `settings` table, so a zero-config Vercel deploy still works
//    (Rule 11). The app shows a banner until a real secret is set, because a
//    key stored next to the data it protects is weaker.
// 3. STRICT_SECRETS=1 and no APP_SECRET: refuse to run.
//
// We never derive the secret from DATABASE_URL: rotating the database
// password would make stored AI keys unreadable and sign everyone out.

import "server-only";
import { eq, sql } from "drizzle-orm";
import { systemActor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db/client";
import { settings } from "@/lib/db/schema";
import { SETTINGS, writeAdminEvent, type SettingKey } from "@/lib/settings";
import { decryptWithKey, deriveKey, encryptWithKey, randomSecret } from "./aes";
import { envAppSecret as envSecret, MissingAppSecret, strictSecretsOn as strictMode } from "./strict";

export { assertStrictSecrets, MissingAppSecret } from "./strict";

/** Settings row holding the generated fallback. Never shown, logged or audited. */
const FALLBACK_KEY = "app_secret_fallback";

export type SecretSource = "env" | "fallback";
export type AppSecret = { secret: string; source: SecretSource };

// One lookup per server process. Parked on globalThis so dev reloads reuse it.
const cache = globalThis as unknown as { unseatAppSecret?: Promise<AppSecret> };

/** The master secret and where it came from. Cached per process. */
export function getAppSecret(): Promise<AppSecret> {
  if (!cache.unseatAppSecret) {
    cache.unseatAppSecret = resolveAppSecret().catch((err) => {
      // Don't cache failures (for example the database was briefly down).
      cache.unseatAppSecret = undefined;
      throw err;
    });
  }
  return cache.unseatAppSecret;
}

/** Test helper: forget the cached secret so the next call resolves again. */
export function resetAppSecretCache(): void {
  cache.unseatAppSecret = undefined;
}

async function resolveAppSecret(): Promise<AppSecret> {
  const env = envSecret();
  if (env) {
    if (env.length < 32) console.warn("APP_SECRET is shorter than 32 characters; use a longer random value.");
    await reencryptFromFallback(env);
    return { secret: env, source: "env" };
  }
  if (strictMode()) throw new MissingAppSecret();
  return { secret: await loadOrCreateFallback(), source: "fallback" };
}

/**
 * Generates the fallback secret the first time and returns the stored one
 * after that. "Insert, do nothing on conflict, then read" means two servers
 * starting at the same moment still end up with the same secret.
 */
async function loadOrCreateFallback(): Promise<string> {
  const db = getDb();
  await db.insert(settings).values({ key: FALLBACK_KEY, value: randomSecret() }).onConflictDoNothing();
  const rows = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, FALLBACK_KEY));
  const value = rows[0]?.value;
  if (typeof value !== "string" || !value) throw new Error("Stored APP_SECRET fallback is missing or invalid");
  return value;
}

/** Keys of settings that contain encrypted values (see mapCiphertexts in the registry). */
function encryptedSettingKeys(): SettingKey[] {
  return (Object.keys(SETTINGS) as SettingKey[]).filter((key) => SETTINGS[key].mapCiphertexts);
}

/**
 * When a real APP_SECRET replaces the fallback, re-encrypt stored secrets with
 * the new key, then delete the fallback. Runs once: after it succeeds there is
 * no fallback row left, so later calls return straight away. An advisory lock
 * makes concurrent servers take turns.
 */
async function reencryptFromFallback(envSecretValue: string): Promise<void> {
  const db = getDb();
  // Cheap check first, so normal requests don't open a transaction.
  const existing = await db.select({ key: settings.key }).from(settings).where(eq(settings.key, FALLBACK_KEY));
  if (existing.length === 0) return;

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('unseat:reencrypt-secrets'))`);
    const rows = await tx.select({ value: settings.value }).from(settings).where(eq(settings.key, FALLBACK_KEY));
    const fallback = rows[0]?.value;
    if (typeof fallback !== "string") return; // another server already finished

    const oldKey = deriveKey(fallback, "encryption");
    const newKey = deriveKey(envSecretValue, "encryption");
    let reencrypted = 0;
    let unreadable = 0;

    const recrypt = (ciphertext: string): string => {
      try {
        const plain = decryptWithKey(ciphertext, oldKey);
        reencrypted++;
        return encryptWithKey(plain, newKey);
      } catch {
        // Can't read it with the old key (for example it was saved under a
        // different secret). Leave it; the admin re-enters it in settings.
        unreadable++;
        return ciphertext;
      }
    };

    for (const key of encryptedSettingKeys()) {
      const def = SETTINGS[key];
      const stored = await tx.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
      if (stored.length === 0 || !def.mapCiphertexts) continue;
      const parsed = def.schema.safeParse(stored[0].value);
      if (!parsed.success) continue;
      // The registry types each mapCiphertexts for its own key; here we loop
      // over all of them, so TypeScript needs a nudge.
      const mapper = def.mapCiphertexts as (v: unknown, r: (c: string) => string) => unknown;
      const updated = mapper(parsed.data, recrypt);
      await tx.update(settings).set({ value: updated, updatedAt: new Date() }).where(eq(settings.key, key));
    }

    await tx.delete(settings).where(eq(settings.key, FALLBACK_KEY));
    await writeAdminEvent(tx, systemActor(), {
      type: "app_secret_set",
      entity: "settings",
      entityId: "app_secret",
      meta: { reencrypted, unreadable },
    });
  });
}
