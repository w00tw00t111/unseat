// GET /api/health: used by the Docker HEALTHCHECK and Azure probes.
// No auth and no secrets in the output.

import { connection } from "next/server";
import * as system from "@/lib/services/system";

export async function GET() {
  // Always run at request time. Without this, Next.js could prerender the
  // response at build time and report a stale database state forever.
  await connection();

  const result = await system.health();
  return Response.json(result, {
    status: result.ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
