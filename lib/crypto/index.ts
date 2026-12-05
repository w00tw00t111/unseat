// Encrypt and decrypt stored secrets, such as the AI provider key (Rule 10).
//
// Usage:
//   const ciphertext = await encryptSecret(apiKey);   // store this
//   const apiKey = await decryptSecret(ciphertext);   // only on the server
//   const hint = lastFour(apiKey);                    // safe to show: "…a1B2"
//
// The key is derived from APP_SECRET (or the generated fallback, see
// ./app-secret.ts). Plaintext secrets never go to the browser.

import "server-only";
import { decryptWithKey, deriveKey, encryptWithKey } from "./aes";
import { getAppSecret } from "./app-secret";

export { lastFour } from "./aes";
export { assertStrictSecrets, getAppSecret, MissingAppSecret, type SecretSource } from "./app-secret";

/** Thrown when a stored secret can't be decrypted (changed, or saved under another APP_SECRET). */
export class SecretUnreadable extends Error {
  constructor() {
    super("This stored secret can't be decrypted. It was saved under a different APP_SECRET; enter it again.");
    this.name = "SecretUnreadable";
  }
}

async function encryptionKey(): Promise<Buffer> {
  const { secret } = await getAppSecret();
  return deriveKey(secret, "encryption");
}

export async function encryptSecret(plaintext: string): Promise<string> {
  return encryptWithKey(plaintext, await encryptionKey());
}

export async function decryptSecret(stored: string): Promise<string> {
  const key = await encryptionKey();
  try {
    return decryptWithKey(stored, key);
  } catch {
    throw new SecretUnreadable();
  }
}

/** The Better Auth signing secret, derived from the same master secret. */
export async function getAuthSecret(): Promise<string> {
  const { secret } = await getAppSecret();
  return deriveKey(secret, "better-auth").toString("base64url");
}
