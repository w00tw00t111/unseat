import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { checkHome, type HomeLookups } from "./proxy-check";

const COOKIE = "better-auth.session_token=abc.def";

function request(path: string, cookie?: string) {
  return new NextRequest(`http://localhost:3000${path}`, { headers: cookie ? { cookie } : {} });
}

function lookups(adminExists: boolean, staff: boolean) {
  return {
    adminExists: vi.fn(async () => adminExists),
    isStaffSession: vi.fn(async () => staff),
  } satisfies HomeLookups;
}

describe("checkHome", () => {
  it("sends a new install (no admin yet) to /setup", async () => {
    const response = await checkHome(request("/"), lookups(false, false));
    expect(response?.status).toBe(307);
    expect(response?.headers.get("location")).toBe("http://localhost:3000/setup");
  });

  it("sends a signed-in agent or admin to /tickets", async () => {
    const fake = lookups(true, true);
    const response = await checkHome(request("/", COOKIE), fake);
    expect(response?.status).toBe(307);
    expect(response?.headers.get("location")).toBe("http://localhost:3000/tickets");
    expect(fake.isStaffSession).toHaveBeenCalledOnce();
  });

  it("lets everyone else see the landing page, including a stale cookie", async () => {
    expect(await checkHome(request("/", COOKIE), lookups(true, false))).toBeNull();
  });

  it("doesn't look up a session when there's no session cookie", async () => {
    const fake = lookups(true, true);
    expect(await checkHome(request("/"), fake)).toBeNull();
    expect(fake.isStaffSession).not.toHaveBeenCalled();
  });

  it("ignores every other path", async () => {
    const fake = lookups(false, true);
    expect(await checkHome(request("/login"), fake)).toBeNull();
    expect(await checkHome(request("/tickets", COOKIE), fake)).toBeNull();
    expect(fake.adminExists).not.toHaveBeenCalled();
  });
});
