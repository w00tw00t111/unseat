// GET /api/wall/<token>: the numbers for one TV wallboard, polled by the
// screen at /wall/<token>. The token in the path is the only key: no cookie,
// no sign-in. Totals only (lib/services/wallboards.ts).
//
// 404 for any link that doesn't work (malformed, unknown, turned off or
// expired), without saying which. 429 past the rate limits
// (WALLBOARD_LIMITS in the service: per board, and for failed lookups).

import { connection, type NextRequest } from "next/server";
import { wallboardActor } from "@/lib/auth/actor";
import { CLIENT_IP_HEADER_NAME } from "@/lib/auth/client-ip";
import { toHttpError } from "@/lib/errors";
import * as wallboards from "@/lib/services/wallboards";

// Never cached anywhere: the numbers are live, and the URL holds a secret.
const HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };

export async function GET(request: NextRequest, { params }: RouteContext<"/api/wall/[token]">) {
  await connection();
  try {
    // Only the proxy's own header, never X-Forwarded-For (lib/auth/client-ip.ts).
    const link = await wallboards.openWallboardLink((await params).token, request.headers.get(CLIENT_IP_HEADER_NAME) || null);
    if (link.status === "rate_limited") {
      return Response.json({ error: "too_many_requests" }, { status: 429, headers: { ...HEADERS, "Retry-After": "60" } });
    }
    if (link.status === "not_found") return Response.json({ error: "not_found" }, { status: 404, headers: HEADERS });
    const data = await wallboards.wallboardData(wallboardActor(link.id), link.id);
    return Response.json(data, { headers: HEADERS });
  } catch (err) {
    const { status, body } = toHttpError(err);
    if (status >= 500) console.error("wallboard: couldn't count", err);
    return Response.json(body, { status, headers: HEADERS });
  }
}
