// Ask for the background sweep now instead of at its next scheduled run (D27).
//
// The work itself still runs only inside /api/internal/sweep, protected by
// CRON_SECRET (Rule 5); this just calls that route over HTTP, the same way the
// scheduler does. Without CRON_SECRET there is no sweep to call, so nothing
// happens. At most once a minute per install (a rate_limits row), so a burst
// of urgent work can't turn into a burst of sweeps.

import { sql } from "drizzle-orm";
import { publicBaseUrl } from "@/lib/auth/base-url";
import { getDb } from "@/lib/db/client";
import { rateLimits } from "@/lib/db/schema";

const KEY = "sweep:kick";

/** Claims this minute's kick. True for the first caller in a minute, false after. */
async function claimKick(): Promise<boolean> {
  const rows = await getDb()
    .insert(rateLimits)
    .values({ key: KEY, count: 1, windowStart: new Date() })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${rateLimits.windowStart} < now() - interval '1 minute' then 1 else ${rateLimits.count} + 1 end`,
        windowStart: sql`case when ${rateLimits.windowStart} < now() - interval '1 minute' then now() else ${rateLimits.windowStart} end`,
      },
    })
    .returning({ count: rateLimits.count });
  return rows[0]?.count === 1;
}

/**
 * Call the sweep now. Returns whether a call was made. Never throws: a kick
 * that fails just leaves the work for the scheduled run.
 */
export async function kickSweep(baseUrl: string | null = publicBaseUrl()): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (!secret || !baseUrl) return false;
  try {
    if (!(await claimKick())) return false;
    // The sweep can take up to a minute and we don't need its answer, so stop
    // waiting after a few seconds; the route carries on and finishes its work.
    await fetch(`${baseUrl}/api/internal/sweep`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(5_000),
    }).catch(() => null);
    return true;
  } catch (error) {
    console.error("[sweep-kick] failed", error instanceof Error ? error.message : error);
    return false;
  }
}
