// POST /api/internal/sweep: scheduled background work (Rule 5).
//
// Retries pending jobs, writes SLA warnings and breaches, and sends
// escalations. It must be idempotent: calling it twice in a row is safe.
// SLA warnings, breaches and escalations arrive in Step 11.

import { checkCronAuth } from "@/lib/internal/cron-auth";
import { runDueJobs } from "@/lib/services/jobs";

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

  const jobs = await runDueJobs();
  return Response.json({ ok: true, ran: ["jobs"], jobs }, { headers: { "Cache-Control": "no-store" } });
}

// Vercel Schedules send POST by default; GET is handy for manual curl tests.
export const POST = handle;
export const GET = handle;
