// Turns the raw system status into the rows shown on /setup: a name, whether
// it's ready, and one plain sentence on how to fix it. Kept separate from the
// page so it can be unit tested.

import type { SystemStatus } from "@/lib/services/system";

export type CheckState = "ready" | "missing" | "blocking";

export type StatusCheck = {
  id: string;
  name: string;
  /** The env var or integration involved, shown in mono. */
  detail: string;
  state: CheckState;
  hint: string;
};

const DATABASE_HINTS: Record<SystemStatus["database"], string> = {
  ready: "Postgres is connected and up to date.",
  not_configured: "Connect a Postgres database. On Vercel, add the Neon integration, then redeploy.",
  unreachable: "Can't reach the database. Check the host and password in DATABASE_URL.",
  not_migrated: "Connected, but the tables are missing. Redeploy, or run npm run db:migrate.",
};

export function toStatusChecks(status: SystemStatus): StatusCheck[] {
  return [
    {
      id: "database",
      name: "Database",
      detail: "DATABASE_URL",
      // Nothing works without a database, so it blocks rather than warns.
      state: status.database === "ready" ? "ready" : "blocking",
      hint: DATABASE_HINTS[status.database],
    },
    {
      id: "email",
      name: "Outbound email",
      detail: "RESEND_API_KEY",
      state: status.email ? "ready" : "missing",
      hint: status.email
        ? "Replies go out through Resend."
        : "Add the Resend integration or set RESEND_API_KEY. Until then, replies can't be sent.",
    },
    {
      id: "inbound",
      name: "Inbound email",
      detail: "RESEND_WEBHOOK_SECRET",
      state: status.inboundWebhook ? "ready" : "missing",
      hint: status.inboundWebhook
        ? "Incoming email is verified before it becomes a ticket."
        : "Set RESEND_WEBHOOK_SECRET so Unseat can verify email sent to your support address.",
    },
    {
      id: "blob",
      name: "File storage",
      detail: "BLOB_READ_WRITE_TOKEN",
      state: status.blob ? "ready" : "missing",
      hint: status.blob
        ? "Attachments and original emails are stored."
        : "Add a Vercel Blob store (or BLOB_DRIVER=local in Docker). Without it, attachments are skipped.",
    },
    {
      id: "cron",
      name: "Background jobs",
      detail: "CRON_SECRET",
      state: status.cronSecret ? "ready" : "missing",
      hint: status.cronSecret
        ? "SLA alerts, escalations and retries run on schedule."
        : "Set CRON_SECRET and redeploy. Until then, SLA alerts and retries don't run.",
    },
    {
      id: "app-secret",
      name: "App secret",
      detail: "APP_SECRET",
      state: status.appSecret ? "ready" : "missing",
      hint: status.appSecret
        ? "Stored AI keys and sessions are protected by your own secret."
        : "Set APP_SECRET. It encrypts stored AI keys and signs sign-in sessions.",
    },
  ];
}
