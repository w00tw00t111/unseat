// System service: health checks and the integration status shown on /setup
// and /settings/status.
//
// Rule 11: missing integrations show a status, never crash. Every check here
// catches its own errors and reports "not connected" instead of throwing.
// Only booleans leave this file, never secret values.

import { sql } from "drizzle-orm";
import { isEmailConfigured } from "@/lib/adapters/email";
import { getDb, isDatabaseConfigured } from "@/lib/db/client";
import { clientIpConfigFromEnv, clientIpSource, type ClientIpSource } from "@/lib/auth/client-ip";
import { getSetting } from "@/lib/settings";
import { ensureReportingViews } from "./reporting-views";

export type DatabaseState = "not_configured" | "unreachable" | "not_migrated" | "ready";

export type SystemStatus = {
  database: DatabaseState;
  adminExists: boolean;
  email: boolean; // outbound email can be sent (Resend, or the capture driver in dev)
  /** "capture" writes mail to .data/outbox instead of sending it (dev and tests). */
  emailDriver: "resend" | "capture" | "none";
  inboundWebhook: boolean; // RESEND_WEBHOOK_SECRET set
  blob: boolean; // a blob store is configured
  cronSecret: boolean; // background jobs can run
  appSecret: boolean; // a real APP_SECRET is set (not the stored fallback)
  ai: boolean; // an AI provider key is saved
  setupTokenRequired: boolean; // SETUP_TOKEN locks /setup
  /** Where sign-in rate limits get each visitor's IP; "shared" = one bucket for everyone. */
  clientIp: ClientIpSource;
  /** The generated reporting views. Only checked on /settings/status (it can rebuild them). */
  reportingViews?: ReportingViewsCheck;
};

export type ReportingViewsCheck =
  | { state: "ready"; rebuilt: boolean }
  | { state: "owner_mismatch"; owner: string; appRole: string; fixSql: string }
  | { state: "error"; message: string };

/** Postgres error code for "table does not exist". */
const UNDEFINED_TABLE = "42P01";

async function checkDatabase(): Promise<{ database: DatabaseState; adminExists: boolean }> {
  if (!isDatabaseConfigured()) return { database: "not_configured", adminExists: false };
  try {
    const rows = await getDb().execute<{ exists: boolean }>(
      sql`select exists (select 1 from users where role = 'admin') as exists`,
    );
    return { database: "ready", adminExists: Boolean(rows[0]?.exists) };
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === UNDEFINED_TABLE) return { database: "not_migrated", adminExists: false };
    return { database: "unreachable", adminExists: false };
  }
}

function blobConfigured(): boolean {
  const driver = process.env.BLOB_DRIVER;
  if (driver === "local") return true;
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

function emailDriver(): SystemStatus["emailDriver"] {
  if (!isEmailConfigured()) return "none";
  return process.env.RESEND_API_KEY && process.env.EMAIL_DRIVER !== "capture" ? "resend" : "capture";
}

async function aiKeySaved(database: DatabaseState): Promise<boolean> {
  if (database !== "ready") return false;
  try {
    return (await getSetting("ai")).apiKey !== null;
  } catch {
    return false;
  }
}

export async function getStatus(options: { reportingViews?: boolean } = {}): Promise<SystemStatus> {
  const db = await checkDatabase();
  return {
    ...(options.reportingViews && db.database === "ready" ? { reportingViews: await checkReportingViews() } : {}),
    ...db,
    email: isEmailConfigured(),
    emailDriver: emailDriver(),
    inboundWebhook: Boolean(process.env.RESEND_WEBHOOK_SECRET),
    blob: blobConfigured(),
    cronSecret: Boolean(process.env.CRON_SECRET),
    appSecret: Boolean(process.env.APP_SECRET?.trim()),
    ai: await aiKeySaved(db.database),
    setupTokenRequired: Boolean(process.env.SETUP_TOKEN),
    clientIp: clientIpSource(clientIpConfigFromEnv()),
  };
}

/**
 * Same self-heal as the sweep: rebuilds the ticket_custom views if they
 * drifted from the custom fields. The app's database role must own them to
 * replace them; when it doesn't, say so with the SQL that fixes it.
 */
async function checkReportingViews(): Promise<ReportingViewsCheck> {
  try {
    const result = await ensureReportingViews();
    if (!result.ownerOk) {
      return { state: "owner_mismatch", owner: result.owner ?? "", appRole: result.appRole, fixSql: result.fixSql ?? "" };
    }
    return { state: "ready", rebuilt: result.rebuilt };
  } catch (err) {
    return { state: "error", message: (err as Error).message ?? "Unknown error" };
  }
}

/** Liveness and readiness for Docker HEALTHCHECK and Azure probes. */
export async function health(): Promise<{ ok: boolean; database: DatabaseState }> {
  const { database } = await checkDatabase();
  // The app is "ok" (alive) even without a database, so /setup can explain
  // what to connect. Probes that need the database can check the field.
  return { ok: true, database };
}
