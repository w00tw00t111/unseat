import { describe, expect, it } from "vitest";
import { decryptWithKey, deriveKey, encryptWithKey, lastFour, randomSecret } from "./aes";

const SECRET = "test-secret-that-is-at-least-32-characters-long";

describe("deriveKey", () => {
  it("gives the same 32-byte key for the same secret and purpose", () => {
    const a = deriveKey(SECRET, "encryption");
    expect(a).toHaveLength(32);
    expect(a.equals(deriveKey(SECRET, "encryption"))).toBe(true);
  });

  it("gives different keys for different purposes and secrets", () => {
    expect(deriveKey(SECRET, "encryption").equals(deriveKey(SECRET, "better-auth"))).toBe(false);
    expect(deriveKey(SECRET, "encryption").equals(deriveKey(`${SECRET}x`, "encryption"))).toBe(false);
  });

  it("refuses an empty secret", () => {
    expect(() => deriveKey("", "encryption")).toThrow();
  });
});

describe("encryptWithKey / decryptWithKey", () => {
  const key = deriveKey(SECRET, "encryption");

  it("round-trips text, including unicode", () => {
    for (const text of ["sk-test-1234", "", "ключ 🔑 キー"]) {
      expect(decryptWithKey(encryptWithKey(text, key), key)).toBe(text);
    }
  });

  it("uses a fresh IV, so the same text encrypts differently each time", () => {
    expect(encryptWithKey("same", key)).not.toBe(encryptWithKey("same", key));
  });

  it("never contains the plaintext", () => {
    expect(encryptWithKey("sk-live-supersecret", key)).not.toContain("supersecret");
  });

  it("fails with the wrong key", () => {
    const stored = encryptWithKey("sk-test-1234", key);
    expect(() => decryptWithKey(stored, deriveKey("another-secret", "encryption"))).toThrow();
  });

  it("fails when the stored value was tampered with", () => {
    const [v, iv, tag, ct] = encryptWithKey("sk-test-1234", key).split(".");
    const flipped = Buffer.from(ct, "base64url");
    flipped[0] ^= 1;
    expect(() => decryptWithKey([v, iv, tag, flipped.toString("base64url")].join("."), key)).toThrow();
  });

  it("rejects values in an unknown format", () => {
    expect(() => decryptWithKey("plain-text", key)).toThrow(/format/);
    expect(() => decryptWithKey("v9.a.b.c", key)).toThrow(/format/);
  });
});

describe("helpers", () => {
  it("lastFour shows only the end", () => {
    expect(lastFour("sk-abcdef1234")).toBe("1234");
    expect(lastFour("ab")).toBe("ab");
  });

  it("randomSecret is 32 random bytes by default", () => {
    const s = randomSecret();
    expect(Buffer.from(s, "base64url")).toHaveLength(32);
    expect(randomSecret()).not.toBe(s);
  });
});
