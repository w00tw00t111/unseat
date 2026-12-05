// POST /api/internal/sweep: scheduled background work (Rule 5).
//
// Retries pending jobs, writes SLA warnings and breaches, and sends
// escalations. It must be idempotent: calling it twice in a row is safe.
// Step 1 only wires up the protection; the work itself arrives in later steps.

import { checkCronAuth } from "@/lib/internal/cron-auth";

async function handle(request: Request) {
  const auth = checkCronAuth(request);
  if (auth === "no_secret") {
    return Response.json(
      { error: "CRON_SECRET is not set, so background jobs are off. See /settings/status." },
      { status: 503 },
    );
  }
  if (auth === "denied") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  return Response.json({ ok: true, ran: [] }, { headers: { "Cache-Control": "no-store" } });
}

// Vercel Schedules send POST by default; GET is handy for manual curl tests.
export const POST = handle;
export const GET = handle;
