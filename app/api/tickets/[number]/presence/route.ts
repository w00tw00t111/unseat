// /api/tickets/123/presence: the ticket page's "who else has this open" beat.
//
// POST { state, seenMessageId } says "I have it open, doing this" and returns
// who else does, plus anything new since the page loaded. POST ?leave=1 (what
// navigator.sendBeacon sends when the page closes) and DELETE remove the
// caller at once. Thin on purpose: lib/services/presence.ts does the work.

import type { NextRequest } from "next/server";
import { getCurrentActor } from "@/lib/auth/session";
import { toHttpError, ValidationFailed } from "@/lib/errors";
import * as presence from "@/lib/services/presence";

const NO_STORE = { "Cache-Control": "no-store" };

function ticketNumber(raw: string): number {
  const number = Number(raw);
  if (!Number.isInteger(number) || number <= 0) throw new ValidationFailed({ number: "Use a ticket number like 123." });
  return number;
}

async function handle(request: NextRequest, ctx: RouteContext<"/api/tickets/[number]/presence">, leaving: boolean) {
  const actor = await getCurrentActor();
  if (!actor) return Response.json({ error: "Unauthorized", message: "Sign in to see who has this ticket open." }, { status: 401, headers: NO_STORE });
  try {
    const number = ticketNumber((await ctx.params).number);
    if (leaving) {
      await presence.leave(actor, { number });
      return new Response(null, { status: 204, headers: NO_STORE });
    }
    const body: unknown = await request.json().catch(() => null);
    const input = body && typeof body === "object" ? body : {};
    // The service validates the rest (parseInput); a bad body is a 400 from there.
    const beat = await presence.beat(actor, { ...input, number } as Parameters<typeof presence.beat>[1]);
    return Response.json(beat, { headers: NO_STORE });
  } catch (err) {
    const { status, body } = toHttpError(err);
    if (status >= 500) console.error("presence beat failed", err);
    return Response.json(body, { status, headers: NO_STORE });
  }
}

export function POST(request: NextRequest, ctx: RouteContext<"/api/tickets/[number]/presence">) {
  return handle(request, ctx, request.nextUrl.searchParams.get("leave") === "1");
}

export function DELETE(request: NextRequest, ctx: RouteContext<"/api/tickets/[number]/presence">) {
  return handle(request, ctx, true);
}
