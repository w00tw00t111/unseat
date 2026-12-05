// The public URL Better Auth puts in magic links and checks request origins
// against. One Docker image serves any install (Rule 3), so this is read from
// the environment at runtime, never baked in at build time.

import type { BetterAuthOptions } from "better-auth";

type Env = Record<string, string | undefined>;

export function authBaseUrl(env: Env = process.env): BetterAuthOptions["baseURL"] {
  // 1. An explicit APP_URL always wins (Docker, Azure, custom setups).
  if (env.APP_URL) return env.APP_URL.replace(/\/+$/, "");

  // 2. On Vercel, accept the production domain and this deployment's own
  //    URLs (previews), and nothing else. Magic links are built from the
  //    request's host, so an unlisted host must never be trusted.
  const vercelHosts = [env.VERCEL_PROJECT_PRODUCTION_URL, env.VERCEL_BRANCH_URL, env.VERCEL_URL].filter(
    (h): h is string => Boolean(h),
  );
  if (vercelHosts.length > 0) {
    return {
      allowedHosts: vercelHosts,
      fallback: `https://${vercelHosts[0]}`,
      protocol: "https",
    };
  }

  // 3. Nothing configured (local dev): Better Auth uses the request's own URL.
  return undefined;
}

/**
 * The one public URL for links that leave the app, such as KB article links
 * in emails (/help/<id>). Null when it can't be known from the environment
 * (local dev without APP_URL); callers then fall back to the request's origin.
 */
export function publicBaseUrl(env: Env = process.env): string | null {
  if (env.APP_URL) return env.APP_URL.replace(/\/+$/, "");
  const host = env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL;
  return host ? `https://${host}` : null;
}
