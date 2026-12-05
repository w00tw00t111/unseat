import { describe, expect, it } from "vitest";
import { safeBlobPath } from "./local";

describe("safeBlobPath", () => {
  it("keeps keys inside the root", () => {
    expect(safeBlobPath("/data", "raw/2026/a.eml")).toMatch(/a\.eml$/);
  });

  it("refuses keys that escape the root", () => {
    expect(() => safeBlobPath("/data", "../etc/passwd")).toThrow();
    expect(() => safeBlobPath("/data", "/etc/passwd")).toThrow();
  });
});
