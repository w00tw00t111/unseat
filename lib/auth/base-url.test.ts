import { describe, expect, it } from "vitest";
import { authBaseUrl, publicBaseUrl } from "./base-url";

describe("publicBaseUrl", () => {
  it("prefers APP_URL and drops a trailing slash", () => {
    expect(publicBaseUrl({ APP_URL: "https://help.acme-robotics.example/", VERCEL_URL: "x.vercel.app" })).toBe(
      "https://help.acme-robotics.example",
    );
  });

  it("uses the Vercel production domain, then the deployment URL", () => {
    expect(publicBaseUrl({ VERCEL_PROJECT_PRODUCTION_URL: "unseat.vercel.app", VERCEL_URL: "x.vercel.app" })).toBe(
      "https://unseat.vercel.app",
    );
    expect(publicBaseUrl({ VERCEL_URL: "x.vercel.app" })).toBe("https://x.vercel.app");
  });

  it("is null when nothing is configured", () => {
    expect(publicBaseUrl({})).toBeNull();
  });
});

describe("authBaseUrl", () => {
  it("trusts only listed Vercel hosts", () => {
    expect(authBaseUrl({ VERCEL_PROJECT_PRODUCTION_URL: "unseat.vercel.app", VERCEL_URL: "x.vercel.app" })).toEqual({
      allowedHosts: ["unseat.vercel.app", "x.vercel.app"],
      fallback: "https://unseat.vercel.app",
      protocol: "https",
    });
    expect(authBaseUrl({})).toBeUndefined();
  });
});
