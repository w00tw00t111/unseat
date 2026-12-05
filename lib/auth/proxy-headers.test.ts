// proxy.ts must replace or remove a client-sent copy of the internal client
// IP header on every request it lets through, and must run on every auth path.

import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/proxy-check", () => ({ checkHome: async () => null, checkSignedInArea: () => null }));
vi.mock("@/app/help/proxy-check", () => ({ checkHelpArticle: async () => null }));

async function loadProxy(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value as string);
  return import("@/proxy");
}

/** The request headers Next.js will pass on, as told by NextResponse.next({ request }). */
function passedOn(response: Response): { names: string[]; get: (name: string) => string | null } {
  const names = (response.headers.get("x-middleware-override-headers") ?? "").split(",").filter(Boolean);
  return { names, get: (name) => response.headers.get(`x-middleware-request-${name}`) };
}

const forged = (extra: Record<string, string> = {}) =>
  new NextRequest("http://localhost:3000/api/auth/sign-in/email", {
    method: "POST",
    headers: { "x-unseat-client-ip": "203.0.113.66", "x-forwarded-for": "203.0.113.7", ...extra },
  });

describe("proxy.ts client IP header", () => {
  it("removes a forged header when there's no trusted source", async () => {
    const { proxy } = await loadProxy({ TRUSTED_PROXIES: "", CLIENT_IP_HEADER: "", VERCEL: "" });
    const out = passedOn(await proxy(forged()));
    expect(out.names.length).toBeGreaterThan(0); // headers are overridden...
    expect(out.names).not.toContain("x-unseat-client-ip"); // ...and ours is gone
    expect(out.get("x-unseat-client-ip")).toBeNull();
  });

  it("overwrites a forged header with the trusted address", async () => {
    const { proxy } = await loadProxy({ TRUSTED_PROXIES: "1", CLIENT_IP_HEADER: "", VERCEL: "" });
    const out = passedOn(await proxy(forged({ "x-forwarded-for": "203.0.113.7, 198.51.100.2" })));
    expect(out.get("x-unseat-client-ip")).toBe("198.51.100.2");
  });

  it("runs on every auth path and page, skipping only static files", async () => {
    const { config } = await loadProxy({});
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    for (const path of [
      "/",
      "/api/auth/sign-in/email",
      "/api/auth/magic-link/verify",
      "/api/auth/get-session",
      "/login",
      "/setup",
      "/account",
      "/settings/users",
      "/api/inbound/email",
      "/api/internal/sweep",
      "/help/abc",
      "/something.json",
    ]) {
      expect(matcher.test(path), path).toBe(true);
    }
    for (const path of ["/_next/static/chunks/a.js", "/_next/image", "/favicon.ico", "/robots.txt", "/landing/shot.webp"]) {
      expect(matcher.test(path), path).toBe(false);
    }
  });
});
