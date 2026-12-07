// The retry queue drained by the sweep (/api/internal/sweep, Rule 5).
//
// Jobs are first run right after the request that created them (in after()).
// Anything that failed, or never ran because the function was stopped, waits
// here until it is due again. Each job type's own runner claims the row in one
// UPDATE, so a job is never run twice at once even if two sweeps overlap.

import "server-only";
import { and, asc, eq, inArray, lt, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { jobs } from "@/lib/db/schema";
import { INBOX_JOB_TYPES, runInboxJob } from "@/lib/services/intake";

/** A job stuck in "running" this long is assumed dead and may be retried. */
const STALE_RUNNING_MS = 10 * 60_000;

/** Stop picking up new jobs after this long, so one sweep fits in one function call. */
const TIME_BUDGET_MS = 60_000;

/** How many jobs one sweep looks at, at most. The next sweep takes the rest. */
const BATCH_SIZE = 50;

export type SweepJobsResult = { checked: number; outcomes: Record<string, number> };

export async function runDueJobs(): Promise<SweepJobsResult> {
  const db = getDb();
  const startedAt = Date.now();
  const now = new Date();

  const due = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        inArray(jobs.type, [...INBOX_JOB_TYPES]),
        or(
          and(eq(jobs.status, "pending"), lte(jobs.runAfter, sql`now()`)),
          and(eq(jobs.status, "running"), lt(jobs.updatedAt, new Date(now.getTime() - STALE_RUNNING_MS))),
        ),
      ),
    )
    .orderBy(asc(jobs.runAfter))
    .limit(BATCH_SIZE);

  const outcomes: Record<string, number> = {};
  for (const job of due) {
    if (Date.now() - startedAt > TIME_BUDGET_MS) break;
    const outcome = await runInboxJob(job.id);
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  return { checked: due.length, outcomes };
}
