// Fake inbound email for local dev, Docker demos and e2e tests:
// POST /api/dev/inbound
//
// Send JSON ({ "from": "ann@acme-robotics.example", "subject": "...", "text": "..." })
// or a raw .eml body. It runs the same intake service as the Resend webhook,
// so no tunnel or real mailbox is needed. Disabled in production unless
// ALLOW_DEV_INBOUND=1 (prod Section 9).

import { after } from "next/server";
import { parseDevInbound } from "@/lib/adapters/email/dev-inbound";
import { systemActor } from "@/lib/auth/actor";
import { toHttpError } from "@/lib/errors";
import { receiveEmail, runTicketJobs } from "@/lib/services/intake";

function enabled(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.ALLOW_DEV_INBOUND === "1";
}

export async function POST(req: Request): Promise<Response> {
  // 404, not 403: in production this endpoint simply doesn't exist.
  if (!enabled()) return Response.json({ error: "NotFound" }, { status: 404 });
  try {
    const email = await parseDevInbound(req);
    const result = await receiveEmail(systemActor(), email);
    if (result.status === "stored") {
      after(() => runTicketJobs(result.ticketId));
    }
    return Response.json(result);
  } catch (err) {
    const { status, body } = toHttpError(err);
    if (status >= 500) console.error("dev inbound failed", err);
    return Response.json(body, { status });
  }
}
