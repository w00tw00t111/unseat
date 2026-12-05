// GET /api/attachments/<id>: the one address for every file on a ticket.
//
// Staff only: the service checks can() against the file's ticket. The
// headers (download-headers.ts) make sure the browser never runs a file.

import type { NextRequest } from "next/server";
import { getCurrentActor } from "@/lib/auth/session";
import { toHttpError } from "@/lib/errors";
import { openAttachment } from "@/lib/services/attachments";
import { downloadHeaders } from "./download-headers";

export async function GET(_request: NextRequest, ctx: RouteContext<"/api/attachments/[id]">) {
  const actor = await getCurrentActor();
  if (!actor) return Response.json({ error: "Unauthorized", message: "Sign in to open files." }, { status: 401 });

  try {
    const { id } = await ctx.params;
    const { attachment, body } = await openAttachment(actor, { id });
    return new Response(body, { status: 200, headers: downloadHeaders(attachment) });
  } catch (err) {
    const { status, body } = toHttpError(err);
    if (status >= 500) console.error("attachment download failed", err);
    return Response.json(body, { status, headers: { "X-Content-Type-Options": "nosniff" } });
  }
}
