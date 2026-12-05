// Setup service: turns a fresh install into a working helpdesk (prod spec
// Section 16). Runs as the system actor, because nobody is signed in yet.
//
// Safety rules:
// - If SETUP_TOKEN is set, the caller must know it (protects a public URL
//   before its owner claims it).
// - Setup runs once. When an admin exists it refuses (Conflict), and an
//   advisory lock stops two people finishing it at the same moment.

import "server-only";
import { timingSafeEqual } from "node:crypto";
import { count, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { systemActor, type Actor } from "@/lib/auth/actor";
import { hashPassword } from "@/lib/auth/auth";
import { getDb } from "@/lib/db/client";
import { businessCalendars, users } from "@/lib/db/schema";
import { AppError, Conflict, ValidationFailed } from "@/lib/errors";
import { setSetting, writeAdminEvent } from "@/lib/settings";
import { saveDefaultMailbox, TimezoneSchema } from "./settings";
import { parseInput } from "./shared";
import { PasswordSchema, savePasswordHash } from "./users";

export const CompleteSetupInput = z.object({
  orgName: z.string().trim().min(1, "Enter your organisation's name.").max(120),
  supportAddress: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v || null)
    .pipe(z.email("Enter a valid email address.").nullable()),
  timezone: TimezoneSchema,
  adminName: z.string().trim().min(1, "Enter your name.").max(200),
  adminEmail: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.")),
  adminPassword: PasswordSchema,
  demoData: z.boolean(),
  setupToken: z.string().optional(),
});

export type DemoSeedResult = Record<"fields" | "articles" | "tickets" | "history" | "workflows", "seeded" | "skipped" | "failed">;

export type SetupResult = { adminId: string; demo: DemoSeedResult | null };

/** Whether /setup asks for SETUP_TOKEN. */
export function isSetupTokenRequired(): boolean {
  return Boolean(process.env.SETUP_TOKEN);
}

/** Constant-time comparison, so response timing doesn't leak the token. */
export function setupTokenMatches(given: string | undefined, expected = process.env.SETUP_TOKEN): boolean {
  if (!expected) return true;
  const a = Buffer.from(given ?? "");
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Mon to Fri, 8:00 to 17:00 (prod spec Section 8). The SLA timers read it.
const DEFAULT_WEEKLY_HOURS = {
  mon: [{ start: "08:00", end: "17:00" }],
  tue: [{ start: "08:00", end: "17:00" }],
  wed: [{ start: "08:00", end: "17:00" }],
  thu: [{ start: "08:00", end: "17:00" }],
  fri: [{ start: "08:00", end: "17:00" }],
  sat: [],
  sun: [],
};

export async function completeSetup(input: z.input<typeof CompleteSetupInput>): Promise<SetupResult> {
  const data = parseInput(CompleteSetupInput, input);
  if (!setupTokenMatches(data.setupToken)) {
    throw new ValidationFailed({ setupToken: "That setup token doesn't match SETUP_TOKEN." });
  }

  const actor = systemActor();
  const passwordHash = await hashPassword(data.adminPassword);

  const adminId = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('unseat:setup'))`);
    const [{ admins }] = await tx.select({ admins: count() }).from(users).where(eq(users.role, "admin"));
    if (admins > 0) throw new Conflict("Setup is already complete. Sign in instead.");

    // The address may already exist as a requester (they emailed the
    // helpdesk first); if so, promote that row instead of failing.
    const existing = await tx.select({ id: users.id }).from(users).where(eq(users.email, data.adminEmail)).limit(1);
    const [admin] = existing[0]
      ? await tx
          .update(users)
          .set({ role: "admin", name: data.adminName, emailVerified: true })
          .where(eq(users.id, existing[0].id))
          .returning({ id: users.id })
      : await tx
          .insert(users)
          .values({ email: data.adminEmail, name: data.adminName, role: "admin", emailVerified: true })
          .returning({ id: users.id });
    await savePasswordHash(tx, admin.id, passwordHash);

    await setSetting("org", { name: data.orgName, supportAddress: null, timezone: data.timezone }, tx);
    await setSetting("setup", { completedAt: new Date().toISOString(), demoData: data.demoData }, tx);
    await saveDefaultMailbox(tx, data.supportAddress, data.orgName);

    const calendars = await tx.select({ id: businessCalendars.id }).from(businessCalendars).limit(1);
    if (calendars.length === 0) {
      await tx.insert(businessCalendars).values({
        name: "Business hours",
        timezone: data.timezone,
        weeklyHours: DEFAULT_WEEKLY_HOURS,
        holidays: [],
      });
    }

    await writeAdminEvent(tx, actor, {
      type: "setup_completed",
      entity: "settings",
      entityId: "setup",
      newValue: {
        orgName: data.orgName,
        supportAddress: data.supportAddress,
        timezone: data.timezone,
        adminEmail: data.adminEmail,
        demoData: data.demoData,
      },
    });
    return admin.id;
  });

  // Demo data is a nice extra: it runs after the admin is saved, and a
  // failure never undoes setup.
  const demo = data.demoData ? await seedDemoData(actor) : null;
  return { adminId, demo };
}

type Seeder = (actor: Actor) => Promise<unknown>;

/**
 * Runs one area's seed function, looked up by name. Each area builds its
 * own seed in its own service. The module is loaded here, inside the try, so
 * a seed that doesn't exist yet (or a module that fails to load) is skipped
 * or reported instead of breaking setup.
 */
async function runSeed(
  load: () => Promise<object>,
  name: string,
  actor: Actor,
): Promise<"seeded" | "skipped" | "failed"> {
  try {
    const fn = (await load())[name as never] as unknown;
    if (typeof fn !== "function") return "skipped";
    await (fn as Seeder)(actor);
    return "seeded";
  } catch (err) {
    if (err instanceof AppError && err.code === "NotImplemented") return "skipped";
    console.error(`setup: demo seed ${name} failed`, err);
    return "failed";
  }
}

/** Fictional demo data for "Acme Robotics". Order matters: tickets use the fields, the workflow runs on the tickets. */
export async function seedDemoData(actor: Actor = systemActor()): Promise<DemoSeedResult> {
  return {
    fields: await runSeed(() => import("./fields"), "seedDemoFields", actor),
    articles: await runSeed(() => import("./kb"), "seedDemoArticles", actor),
    tickets: await runSeed(() => import("./tickets"), "seedDemoTickets", actor),
    // A few weeks of backdated tickets so the reports have something to show.
    history: await runSeed(() => import("./reports-demo"), "seedDemoHistory", actor),
    // Last: the sample rule runs once over the sample tickets.
    workflows: await runSeed(() => import("./workflows"), "seedDemoWorkflows", actor),
  };
}
