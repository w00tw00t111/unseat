// Runs before a page renders (Next.js 16's name for middleware). A project
// has one proxy file, so each area keeps its check in its own module and
// this file runs them in turn. Each check returns a response to send, or
// null to carry on to the page.

import { NextResponse, type NextRequest } from "next/server";
import { checkHelpArticle } from "@/app/help/proxy-check";
import { checkHome, checkSignedInArea } from "@/lib/auth/proxy-check";

export async function proxy(request: NextRequest) {
  return (await checkHome(request)) ?? checkSignedInArea(request) ?? (await checkHelpArticle(request)) ?? NextResponse.next();
}

// Only these paths reach the proxy. /login, /setup, /api/* and static
// files never do.
export const config = {
  matcher: ["/", "/help/:id", "/tickets/:path*", "/kb/:path*", "/reports/:path*", "/settings/:path*", "/account/:path*"],
};
