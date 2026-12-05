// GET /: a new install goes straight to /setup with a real HTTP redirect
// (works without JavaScript, and for curl and health checkers).
// Signed-in agents will land on the inbox (Step 4); in Step 12 this becomes a
// public landing page for signed-out visitors.

import { connection } from "next/server";
import * as system from "@/lib/services/system";

export async function GET(request: Request) {
  await connection();
  const status = await system.getStatus();
  const target = status.adminExists ? "/login" : "/setup";
  return Response.redirect(new URL(target, request.url), 307);
}
