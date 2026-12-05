// Runs before every page and API route (Next.js 16's name for middleware).
// A project has one proxy file, so each area keeps its check in its own
// module and this file runs them in turn. Each check returns a response to
// send, or null to carry on to the page.
//
// It also decides, for every request, which IP address it came from
// (lib/auth/client-ip.ts) and passes that on in an internal header. That's
// why it matches everything but static files: a client-sent copy of that
// header must never get past this point.

import { NextResponse, type NextRequest } from "next/server";
import { checkHelpArticle } from "@/app/help/proxy-check";
import { CLIENT_IP_HEADER_NAME, clientIpConfigFromEnv, getClientIp } from "@/lib/auth/client-ip";
import { checkHome, checkSignedInArea } from "@/lib/auth/proxy-check";

// Read once per server process; changing these env vars needs a restart.
const clientIpConfig = clientIpConfigFromEnv();

/** The request headers to pass on: the client's own copy of our IP header replaced or removed. */
export function forwardedHeaders(request: NextRequest): Headers {
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER_NAME);
  const ip = getClientIp(request.headers, clientIpConfig);
  if (ip) headers.set(CLIENT_IP_HEADER_NAME, ip);
  return headers;
}

export async function proxy(request: NextRequest) {
  const headers = forwardedHeaders(request);
  return (
    (await checkHome(request)) ??
    checkSignedInArea(request) ??
    (await checkHelpArticle(request, headers)) ??
    NextResponse.next({ request: { headers } })
  );
}

// Everything except Next.js build files, image optimisation and the known
// static files in public/. Listed by name on purpose: a pattern like "any
// path with a file extension" would also skip a route that happens to end
// in ".json". The checks above only act on their own paths and return null
// quickly for the rest.
export const config = {
  matcher: ["/((?!_next/static/|_next/image|favicon\\.ico$|robots\\.txt$|landing/).*)"],
};
