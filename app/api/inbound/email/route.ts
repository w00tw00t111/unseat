// Resend inbound webhook: POST /api/inbound/email
//
// Verifies the signature, stores the email through the intake service, and
// answers 200 quickly (slow answers make Resend retry). Follow-up work
// (acknowledgement, notifications, workflows, AI) runs after the response.

import { after } from "next/server";
import { getInboundWebhookAdapter } from "@/lib/adapters/email";
import { IgnoredWebhookEvent } from "@/lib/adapters/email/errors";
import { systemActor } from "@/lib/auth/actor";
import { toHttpError } from "@/lib/errors";
import { receiveEmail, runTicketJobs } from "@/lib/services/intake";

// Follow-up work in after() shares this time budget.
export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  try {
    const email = await getInboundWebhookAdapter().parseInbound(req);
    const result = await receiveEmail(systemActor(), email);
    if (result.status === "stored") {
      after(() => runTicketJobs(result.ticketId));
    }
    return Response.json({ status: result.status });
  } catch (err) {
    if (err instanceof IgnoredWebhookEvent) return Response.json({ status: "ignored" });
    const { status, body } = toHttpError(err);
    if (status >= 500) console.error("inbound email failed", err);
    // InvalidWebhook carries status 401; toHttpError maps AppErrors by status.
    return Response.json(body, { status });
  }
}
