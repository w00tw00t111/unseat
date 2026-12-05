import { describe, expect, it } from "vitest";
import { checkCronAuth } from "./cron-auth";

function req(auth?: string) {
  return new Request("http://localhost/api/internal/sweep", {
    method: "POST",
    headers: auth ? { authorization: auth } : {},
  });
}

describe("checkCronAuth", () => {
  it("refuses to run when CRON_SECRET is not set", () => {
    expect(checkCronAuth(req("Bearer anything"), undefined)).toBe("no_secret");
    expect(checkCronAuth(req("Bearer anything"), "")).toBe("no_secret");
  });

  it("accepts only the exact bearer token", () => {
    expect(checkCronAuth(req("Bearer s3cret"), "s3cret")).toBe("ok");
    expect(checkCronAuth(req("Bearer wrong!"), "s3cret")).toBe("denied");
    expect(checkCronAuth(req("s3cret"), "s3cret")).toBe("denied");
    expect(checkCronAuth(req(), "s3cret")).toBe("denied");
  });
});
