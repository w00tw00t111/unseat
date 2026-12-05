// Rule 5: background work runs only in /api/internal/* routes, protected by
// CRON_SECRET. Any scheduler (Vercel Schedules, an Azure Container Apps job,
// plain cron + curl) calls them with `Authorization: Bearer <CRON_SECRET>`.

import { timingSafeEqual } from "node:crypto";

export type CronAuthResult = "ok" | "no_secret" | "denied";

export function checkCronAuth(request: Request, secret = process.env.CRON_SECRET): CronAuthResult {
  // No secret configured: refuse to run at all. There is no in-process fallback.
  if (!secret) return "no_secret";

  const header = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;

  // Constant-time comparison so response timing doesn't leak the secret.
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return "denied";
  return "ok";
}
