import { describe, expect, it } from "vitest";
import { generateReportingPassword, isScramVerifier, scramVerifier } from "./scram";

// Produced by Postgres 16 itself: `create role ... password 'Unseat-vector-p4ss_word'`
// with password_encryption = scram-sha-256, then read from pg_authid.rolpassword.
const POSTGRES_VECTOR = {
  password: "Unseat-vector-p4ss_word",
  verifier:
    "SCRAM-SHA-256$4096:bogmC2l+M6RniEty75Tf4Q==$mpa3FDBHF5RW5HTK1P6maVY/SdcHDDXEy0Xi8akbvD4=:CjFi252iD6OhvwlzjShOgW03I4DFF5eBDNusmbsYaPU=",
};

describe("scramVerifier", () => {
  it("matches the verifier Postgres computes for the same password and salt", () => {
    const salt = Buffer.from(POSTGRES_VECTOR.verifier.split(":")[1].split("$")[0], "base64");
    expect(scramVerifier(POSTGRES_VECTOR.password, salt)).toBe(POSTGRES_VECTOR.verifier);
  });

  it("uses a fresh random salt each time", () => {
    const a = scramVerifier("same password");
    const b = scramVerifier("same password");
    expect(a).not.toBe(b);
    expect(isScramVerifier(a)).toBe(true);
    expect(isScramVerifier(b)).toBe(true);
  });

  it("rejects a salt of the wrong size", () => {
    expect(() => scramVerifier("x", Buffer.alloc(8))).toThrow(/16 bytes/);
  });
});

describe("isScramVerifier", () => {
  it("accepts the Postgres vector", () => {
    expect(isScramVerifier(POSTGRES_VECTOR.verifier)).toBe(true);
  });

  it.each([
    ["plain password", "hunter2"],
    ["md5 hash", "md5" + "a".repeat(32)],
    ["other iteration count", POSTGRES_VECTOR.verifier.replace("$4096:", "$10000:")],
    ["sql injection", POSTGRES_VECTOR.verifier + "'; drop table users; --"],
    ["quote inside", POSTGRES_VECTOR.verifier.replace("bogm", "bo'm")],
    ["trailing newline", POSTGRES_VECTOR.verifier + "\n"],
    ["empty", ""],
  ])("rejects %s", (_label, value) => {
    expect(isScramVerifier(value)).toBe(false);
  });
});

describe("generateReportingPassword", () => {
  it("is 32 random bytes as base64url", () => {
    const p = generateReportingPassword();
    expect(p).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(p, "base64url")).toHaveLength(32);
    expect(generateReportingPassword()).not.toBe(p);
  });
});
