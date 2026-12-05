// The sign-in part of proxy.ts: a real HTTP 307 to /login for signed-out
// visitors to the signed-in areas, and the "/" routing (checkHome, below).
//
// Why in Proxy: the signed-in pages share a prerendered shell, so without
// this a signed-out visitor gets HTTP 200 and a redirect streamed in
// afterwards, which curl and browsers without JavaScript don't follow.
//
// This is only a fast, optimistic check: "is there a session cookie at all?"
// The cookie isn't validated here. The real session and role checks still
// happen in app/(app)/layout.tsx and in every service (lib/auth/can.ts).

import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

/** The signed-in areas. Keep in step with the matcher in proxy.ts. */
const SIGNED_IN_AREAS = ["/tickets", "/kb", "/reports", "/settings", "/account"];

function isSignedInArea(pathname: string): boolean {
  return SIGNED_IN_AREAS.some((area) => pathname === area || pathname.startsWith(`${area}/`));
}

/** Returns a redirect to /login?next=<path>, or null to carry on. */
export function checkSignedInArea(request: NextRequest): NextResponse | null {
  if (!isSignedInArea(request.nextUrl.pathname)) return null;
  if (getSessionCookie(request)) return null;

  const { pathname, search } = request.nextUrl;
  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(login, 307);
}

// ---------------------------------------------------------------------------
// "/": the public landing page, or straight into the app
// ---------------------------------------------------------------------------

/** What checkHome needs to know; swapped for fakes in tests. */
export type HomeLookups = {
  adminExists: () => Promise<boolean>;
  /** Whether these request headers carry a valid session for an agent or admin. */
  isStaffSession: (headers: Headers) => Promise<boolean>;
};

const homeLookups: HomeLookups = {
  adminExists: async () => (await (await import("@/lib/services/system")).getStatus()).adminExists,
  isStaffSession: async (headers) => {
    const [{ getAuth, isStaffRole }, { getDb }, { users }, { eq }] = await Promise.all([
      import("./auth"),
      import("@/lib/db/client"),
      import("@/lib/db/schema"),
      import("drizzle-orm"),
    ]);
    const session = await (await getAuth()).api.getSession({ headers });
    if (!session) return false;
    // Read the role from the database: someone demoted to requester keeps
    // their old session cookie but must not get into the app.
    const [user] = await getDb().select({ role: users.role }).from(users).where(eq(users.id, session.user.id)).limit(1);
    return isStaffRole(user?.role);
  },
};

/**
 * A 307 to another path on this site. Proxy responses need an absolute URL;
 * nextUrl follows the request's Host header (like checkSignedInArea above),
 * so it stays right behind Docker or a reverse proxy.
 */
function redirectTo(request: NextRequest, pathname: string): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  url.search = "";
  return NextResponse.redirect(url, 307);
}

/**
 * "/" for each visitor, as a real HTTP redirect (works without JavaScript):
 * - a new install with no admin yet → /setup
 * - a signed-in agent or admin → /tickets
 * - everyone else (including a stale or requester's cookie) → null, so the
 *   public landing page renders with a 200
 * Unlike the signed-in areas, the session is really checked here, because a
 * stale cookie must get the landing page, not a /tickets → /login bounce.
 */
export async function checkHome(request: NextRequest, lookups: HomeLookups = homeLookups): Promise<NextResponse | null> {
  if (request.nextUrl.pathname !== "/") return null;
  if (!(await lookups.adminExists())) return redirectTo(request, "/setup");
  // Only look the session up when there's a cookie to look up.
  if (getSessionCookie(request) && (await lookups.isStaffSession(request.headers))) return redirectTo(request, "/tickets");
  return null;
}
