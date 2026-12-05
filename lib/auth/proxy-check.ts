// The sign-in part of proxy.ts: a real HTTP 307 to /login for signed-out
// visitors to the signed-in areas.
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
const SIGNED_IN_AREAS = ["/tickets", "/kb", "/settings", "/account"];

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
