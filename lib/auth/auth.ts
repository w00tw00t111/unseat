// Better Auth: sign-in with email + password or a magic link.
//
// Rules this file enforces (prod spec Section 14):
// - Nobody signs themselves up. The first admin is created in /setup; everyone
//   else is invited by an admin. Both sign-in methods have sign-up disabled.
// - Requesters (people who email the helpdesk) never sign in: they get no
//   magic link and no session, even though they have a row in `users`.
// - Sign-in attempts are rate limited in Postgres, because in-memory counters
//   reset on every serverless instance.
// - The signing secret is derived from APP_SECRET (or the stored fallback).
//
// The instance is built on first use, not at import time, because reading
// the secret may need the database.

import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { getAuthSecret } from "@/lib/crypto";
import { getDb } from "@/lib/db/client";
import { accounts, authRateLimits, sessions, users, verifications } from "@/lib/db/schema";
import { sendInviteEmail, sendMagicLinkEmail } from "./auth-email";
import { authBaseUrl } from "./base-url";
import { CLIENT_IP_HEADER_NAME, clientIpConfigFromEnv, clientIpSource } from "./client-ip";

/** Roles that may sign in to the app. Requesters may not. */
export const STAFF_ROLES = ["admin", "agent"] as const;

export function isStaffRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "agent";
}

/** Magic links (and invite links) expire after this many seconds. */
export const MAGIC_LINK_TTL_SECONDS = 10 * 60;

async function roleOf(where: { id?: string; email?: string }): Promise<string | null> {
  const db = getDb();
  const condition = where.id ? eq(users.id, where.id) : eq(users.email, (where.email ?? "").toLowerCase());
  const rows = await db.select({ role: users.role }).from(users).where(condition).limit(1);
  return rows[0]?.role ?? null;
}

function createAuth(secret: string) {
  return betterAuth({
    appName: "Unseat",
    secret,
    baseURL: authBaseUrl(),
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      // Our table names are plural; tell Better Auth which table is which.
      schema: { user: users, session: sessions, account: accounts, verification: verifications, rateLimit: authRateLimits },
    }),
    advanced: {
      // Ids are UUIDs, like every other table.
      database: { generateId: "uuid" },
      // The client's address for rate limits and session records comes only
      // from the header proxy.ts sets (lib/auth/client-ip.ts), never from a
      // client-sent X-Forwarded-For. No address: one shared bucket.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER_NAME] },
    },
    user: {
      additionalFields: {
        // input: false means nobody can set their own role through the auth API.
        role: { type: "string", required: false, defaultValue: "requester", input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 10,
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-in/magic-link": { window: 60, max: 5 },
      },
    },
    databaseHooks: {
      session: {
        create: {
          // Last line of defence: no session for anyone who isn't staff,
          // whichever sign-in method they used.
          before: async (session) => {
            if (!isStaffRole(await roleOf({ id: session.userId }))) return false;
          },
        },
      },
    },
    plugins: [
      magicLink({
        disableSignUp: true,
        expiresIn: MAGIC_LINK_TTL_SECONDS,
        // Hash tokens at rest, so a database leak doesn't leak working links.
        storeToken: "hashed",
        sendMagicLink: async ({ email, url, metadata }) => {
          // Requesters and unknown addresses get nothing. The sign-in page
          // shows the same "check your email" message either way, so it
          // can't be used to find out who has an account.
          if (!isStaffRole(await roleOf({ email }))) return;
          if (metadata?.invitedBy) {
            await sendInviteEmail(email, String(metadata.invitedBy), url);
          } else {
            await sendMagicLinkEmail(email, url);
          }
        },
      }),
      // Lets server actions set the session cookie. Must be the last plugin.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

const cache = globalThis as unknown as { unseatAuth?: Promise<Auth> };

/** Says once, at start-up, when sign-in limits can't tell visitors apart. */
function warnAboutClientIp(): void {
  if (process.env.NODE_ENV !== "production") return;
  const config = clientIpConfigFromEnv();
  if (config.invalid.length) console.warn(`TRUSTED_PROXIES: ignoring entries that aren't an address, range or hop count: ${config.invalid.join(", ")}`);
  if (clientIpSource(config) === "shared") {
    console.warn(
      "Sign-in rate limits are shared by all visitors: no trusted source for the client's IP address. Set TRUSTED_PROXIES (see docs/self-hosting.md).",
    );
  }
}

/** The Better Auth instance, built once per server process. */
export function getAuth(): Promise<Auth> {
  if (!cache.unseatAuth) {
    warnAboutClientIp();
    cache.unseatAuth = getAuthSecret()
      .then(createAuth)
      .catch((err) => {
        cache.unseatAuth = undefined; // retry on the next request
        throw err;
      });
  }
  return cache.unseatAuth;
}

/** Hashes a password the same way Better Auth does, so its sign-in can check it. */
export async function hashPassword(password: string): Promise<string> {
  const ctx = await (await getAuth()).$context;
  return ctx.password.hash(password);
}

/** Checks a password against a stored hash (Better Auth's own check). */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const ctx = await (await getAuth()).$context;
  return ctx.password.verify({ password, hash });
}

/** Better Auth stores password sign-in as an account with this provider id. */
export const CREDENTIAL_PROVIDER = "credential";

/** Test helper: forget the instance (for example after changing env vars). */
export function resetAuthCache(): void {
  cache.unseatAuth = undefined;
}
