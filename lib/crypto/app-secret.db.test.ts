// APP_SECRET fallback and re-encryption against a real Postgres (D14).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("app secret", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  const savedEnv = { APP_SECRET: process.env.APP_SECRET, STRICT_SECRETS: process.env.STRICT_SECRETS };

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
  });

  afterEach(async () => {
    const { resetAppSecretCache } = await import("./app-secret");
    resetAppSecretCache();
  });

  afterAll(async () => {
    process.env.APP_SECRET = savedEnv.APP_SECRET;
    process.env.STRICT_SECRETS = savedEnv.STRICT_SECRETS;
    const { getDb } = await import("@/lib/db/client");
    await (getDb() as unknown as { $client: { end: () => Promise<void> } }).$client.end();
    delete (globalThis as { unseatDb?: unknown }).unseatDb;
    await temp?.drop();
  });

  it("refuses to run in strict mode without APP_SECRET", async () => {
    delete process.env.APP_SECRET;
    process.env.STRICT_SECRETS = "1";
    const { getAppSecret, assertStrictSecrets, MissingAppSecret } = await import("./app-secret");
    expect(() => assertStrictSecrets()).toThrow(MissingAppSecret);
    await expect(getAppSecret()).rejects.toThrow(MissingAppSecret);
    delete process.env.STRICT_SECRETS;
  });

  it("generates one fallback, even when many requests ask at once", async () => {
    delete process.env.APP_SECRET;
    const { getAppSecret, resetAppSecretCache } = await import("./app-secret");
    // Simulate separate server processes by clearing the per-process cache between calls.
    const results = await Promise.all(
      Array.from({ length: 8 }, async () => {
        resetAppSecretCache();
        return getAppSecret();
      }),
    );
    expect(new Set(results.map((r) => r.secret)).size).toBe(1);
    expect(results[0].source).toBe("fallback");
    expect(Buffer.from(results[0].secret, "base64url")).toHaveLength(32);
  });

  it("round-trips a secret and re-encrypts it once a real APP_SECRET is set", async () => {
    delete process.env.APP_SECRET;
    const crypto = await import("./index");
    const { getSetting, setSetting, SETTINGS } = await import("@/lib/settings");
    const { getDb } = await import("@/lib/db/client");
    const { adminEvents, settings } = await import("@/lib/db/schema");

    const ciphertext = await crypto.encryptSecret("sk-test-abcd1234");
    expect(await crypto.decryptSecret(ciphertext)).toBe("sk-test-abcd1234");
    await setSetting("ai", { ...SETTINGS.ai.default, provider: "openai", apiKey: { ciphertext, last4: "1234" } });

    // The admin adds APP_SECRET and redeploys.
    process.env.APP_SECRET = "a-real-app-secret-with-plenty-of-characters-0123";
    (await import("./app-secret")).resetAppSecretCache();
    expect((await crypto.getAppSecret()).source).toBe("env");

    const ai = await getSetting("ai");
    expect(ai.apiKey?.ciphertext).not.toBe(ciphertext);
    expect(await crypto.decryptSecret(ai.apiKey!.ciphertext)).toBe("sk-test-abcd1234");

    // The fallback is gone and the change is audited, without the secret.
    const fallback = await getDb().select().from(settings).where(eq(settings.key, "app_secret_fallback"));
    expect(fallback).toHaveLength(0);
    const events = await getDb().select().from(adminEvents).where(eq(adminEvents.type, "app_secret_set"));
    expect(events).toHaveLength(1);
    expect(events[0].meta).toEqual({ reencrypted: 1, unreadable: 0 });
    expect(JSON.stringify(events[0])).not.toContain("sk-test");
  });

  it("reports a value saved under another secret as unreadable", async () => {
    const crypto = await import("./index");
    const stored = await crypto.encryptSecret("sk-other");
    process.env.APP_SECRET = "yet-another-app-secret-with-plenty-of-characters";
    (await import("./app-secret")).resetAppSecretCache();
    await expect(crypto.decryptSecret(stored)).rejects.toThrow(crypto.SecretUnreadable);
  });
});
