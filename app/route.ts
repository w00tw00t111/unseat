// GET /: a new install goes straight to /setup with a real HTTP redirect
// (works without JavaScript, and for curl and health checkers).
// Signed-in agents will land on the inbox (Step 4); in Step 12 this becomes a
// public landing page for signed-out visitors.

import { connection } from "next/server";
import * as system from "@/lib/services/system";

export async function GET() {
  await connection();
  const status = await system.getStatus();
  const target = status.adminExists ? "/login" : "/setup";

  // A relative Location on purpose: behind Docker or a proxy, request.url can
  // carry the bind address (http://0.0.0.0:3000), which browsers can't open.
  return new Response(null, { status: 307, headers: { Location: target } });
}
