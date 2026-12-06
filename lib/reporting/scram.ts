// SCRAM-SHA-256 password verifiers, computed in Node.
//
// Postgres accepts a ready-made verifier in `create role ... password '...'`
// and stores it as given, so the plain password never reaches the database
// server or its statement logs. The format and steps are RFC 5802 / RFC 7677,
// the same ones Postgres uses (src/common/scram-common.c):
//
//   SaltedPassword = PBKDF2-HMAC-SHA-256(password, salt, 4096)
//   StoredKey      = SHA-256(HMAC(SaltedPassword, "Client Key"))
//   ServerKey      = HMAC(SaltedPassword, "Server Key")
//   verifier       = SCRAM-SHA-256$4096:<salt>$<StoredKey>:<ServerKey>   (base64)
//
// Our generated passwords are base64url (plain ASCII), so the SASLprep
// normalisation step Postgres applies is a no-op for them.

import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

export const SCRAM_ITERATIONS = 4096;

/** Exactly what scramVerifier() produces: 16-byte salt, 32-byte keys, base64. */
const VERIFIER_PATTERN = /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/;

/** Builds the verifier Postgres stores for `password`. Pass `salt` only in tests. */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16)): string {
  if (salt.length !== 16) throw new Error("SCRAM salt must be 16 bytes");
  const salted = pbkdf2Sync(password, salt, SCRAM_ITERATIONS, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

/**
 * True only for a verifier in the exact shape above. Role DDL can't take bind
 * parameters, so this check is what makes it safe to put the verifier in SQL:
 * the pattern allows no quotes, spaces or backslashes.
 */
export function isScramVerifier(value: string): boolean {
  return VERIFIER_PATTERN.test(value);
}

/** A new random password: 32 bytes, base64url (43 characters, no padding). */
export function generateReportingPassword(): string {
  return randomBytes(32).toString("base64url");
}
