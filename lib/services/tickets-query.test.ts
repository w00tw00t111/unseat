import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, escapeLike } from "./tickets-query";

describe("ticket cursors", () => {
  it("round-trips, keeping microseconds", () => {
    const cursor = { at: "2026-12-05 11:30:32.123456+00", id: "3c745a13-1a37-4b3a-ad09-f284ab120a36", by: "updated_at" as const };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    // A cursor from before sorting existed still reads as created_at.
    const old = Buffer.from(JSON.stringify([cursor.at, cursor.id])).toString("base64url");
    expect(decodeCursor(old)).toEqual({ ...cursor, by: "created_at" });
    expect(decodeCursor(Buffer.from(JSON.stringify([cursor.at, cursor.id, "subject"])).toString("base64url"))).toBeNull();
  });

  it("rejects junk", () => {
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(Buffer.from('["x","y"]').toString("base64url"))).toBeNull();
    expect(decodeCursor(Buffer.from("{}").toString("base64url"))).toBeNull();
  });
});

describe("escapeLike", () => {
  it("escapes wildcards and backslashes", () => {
    expect(escapeLike("50%_off\\")).toBe("50\\%\\_off\\\\");
    expect(escapeLike("vpn")).toBe("vpn");
  });
});
