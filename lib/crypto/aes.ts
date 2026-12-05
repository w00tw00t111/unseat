// Low-level encryption helpers (Rule 10). Pure functions, no database, so
// they're easy to unit test. App code uses ./index.ts, which picks the key.
//
// We use AES-256-GCM: it encrypts *and* detects tampering. If anyone edits a
// stored value, or tries to decrypt it with the wrong key, decryption fails
// loudly instead of returning garbage.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/** What a derived key is for. Each purpose gets a different key from the same secret. */
export type KeyPurpose = "encryption" | "better-auth";

// Bump the version if the format below ever changes, so old values can still
// be read and upgraded.
const FORMAT_VERSION = "v1";
const IV_BYTES = 12; // the standard nonce size for GCM
const KEY_BYTES = 32; // 256-bit key

/**
 * Turns APP_SECRET into a 32-byte key for one purpose.
 *
 * HKDF is a standard way to stretch one secret into several independent keys.
 * The session secret and the encryption key come from the same APP_SECRET,
 * but knowing one tells you nothing about the other.
 */
export function deriveKey(appSecret: string, purpose: KeyPurpose): Buffer {
  if (!appSecret) throw new Error("deriveKey needs a non-empty secret");
  const derived = hkdfSync("sha256", appSecret, "unseat", `unseat:${purpose}:v1`, KEY_BYTES);
  return Buffer.from(derived);
}

/** Encrypts text. Output looks like `v1.<iv>.<tag>.<ciphertext>` (base64url parts). */
export function encryptWithKey(plaintext: string, key: Buffer): string {
  // A fresh random IV every time: encrypting the same text twice gives
  // different output, and GCM is only safe if an IV is never reused.
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [FORMAT_VERSION, iv, tag, ciphertext]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

/** Decrypts a value from encryptWithKey. Throws if it was changed or the key is wrong. */
export function decryptWithKey(stored: string, key: Buffer): string {
  const [version, iv, tag, ciphertext] = stored.split(".");
  if (version !== FORMAT_VERSION || !iv || !tag || ciphertext === undefined) {
    throw new Error("Not an encrypted value in a format this version understands");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]);
  return plaintext.toString("utf8");
}

/** The last 4 characters, for showing which key is saved without revealing it. */
export function lastFour(plaintext: string): string {
  return plaintext.slice(-4);
}

/** A new random secret, e.g. the APP_SECRET fallback (32 bytes, base64url). */
export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}
