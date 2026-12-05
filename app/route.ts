// GET /: sends each visitor to the right place with a real HTTP redirect
// (works without JavaScript, and for curl and health checkers):
// - a new install with no admin yet → /setup
// - a signed-in agent or admin → /tickets
// - everyone else → /login
// In Step 12 the last case becomes a public landing page.

import { connection } from "next/server";
import { getViewer } from "@/lib/auth/session";
import * as system from "@/lib/services/system";

export async function GET() {
  await connection();
  const status = await system.getStatus();

  let target = "/login";
  if (!status.adminExists) target = "/setup";
  else if (await getViewer()) target = "/tickets";

  // A relative Location on purpose: behind Docker or a proxy, request.url can
  // carry the bind address (http://0.0.0.0:3000), which browsers can't open.
  return new Response(null, { status: 307, headers: { Location: target } });
}
