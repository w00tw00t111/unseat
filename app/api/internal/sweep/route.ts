// POST /api/internal/sweep: scheduled background work (Rule 5).
//
// Retries pending jobs, writes SLA warnings and breaches, sends
// escalations, runs the runbook checks, and removes uploads never sent. It must be idempotent: calling it twice in a row is safe.

import { systemActor } from "@/lib/auth/actor";
import { checkCronAuth } from "@/lib/internal/cron-auth";
import { cleanupUnsentUploads } from "@/lib/services/attachments";
import { runDueJobs } from "@/lib/services/jobs";
import { sweepRunbooks } from "@/lib/services/runbook-sweep";
import { sweepSla } from "@/lib/services/sla";

/** Runs one part of the sweep; a failure is reported without stopping the other parts. */
async function attempt<T>(name: string, work: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await work();
  } catch (error) {
    console.error(`[sweep] ${name} failed`, error);
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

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

  // SLA first: warnings and breaches are time-sensitive, and the escalation
  // emails they queue are sent right away. Then retry whatever is still pending.
  const sla = await attempt("sla", () => sweepSla());
  // Runbooks: overdue tasks (once per due date), Day-1 readiness (once per
  // start date) and stakeholder links that have come due. Safe to run twice.
  const runbooks = await attempt("runbooks", () => sweepRunbooks());
  const jobs = await attempt("jobs", () => runDueJobs());
  // Files uploaded for a reply that was never sent, after a day.
  const attachments = await attempt("attachments", () => cleanupUnsentUploads(systemActor()));
  const ok = !("error" in sla) && !("error" in runbooks) && !("error" in jobs) && !("error" in attachments);
  return Response.json(
    { ok, ran: ["sla", "runbooks", "jobs", "attachments"], sla, runbooks, jobs, attachments },
    { status: ok ? 200 : 500, headers: { "Cache-Control": "no-store" } },
  );
}

// Vercel Schedules send POST by default; GET is handy for manual curl tests.
export const POST = handle;
export const GET = handle;
