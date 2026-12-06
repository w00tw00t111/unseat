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
  /** SQL or a command that fixes it, shown with a copy button. */
  code?: string;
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
      hint:
        status.emailDriver === "resend"
          ? "Replies and sign-in links go out through Resend."
          : status.emailDriver === "capture"
            ? "Dev mode: outgoing mail is saved to .data/outbox instead of being sent. Set RESEND_API_KEY to send."
            : "Add the Resend integration or set RESEND_API_KEY. Until then, replies and sign-in links can't be sent.",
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
      id: "ai",
      name: "AI provider",
      detail: "Settings → AI",
      state: status.ai ? "ready" : "missing",
      hint: status.ai
        ? "An AI key is saved, encrypted. Tickets are triaged and drafts written."
        : "Add an OpenAI or Anthropic key in Settings → AI. Until then, tickets wait for a person.",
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
    {
      id: "client-ip",
      name: "Sign-in rate limits",
      detail: "TRUSTED_PROXIES",
      state: status.clientIp === "shared" ? "missing" : "ready",
      hint: CLIENT_IP_HINTS[status.clientIp],
    },
    ...(status.reportingViews ? [reportingViewsCheck(status.reportingViews)] : []),
  ];
}

function reportingViewsCheck(check: NonNullable<SystemStatus["reportingViews"]>): StatusCheck {
  const base = { id: "reporting-views", name: "Reporting views", detail: "reporting.ticket_custom" };
  if (check.state === "ready") {
    return {
      ...base,
      state: "ready",
      hint: check.rebuilt
        ? "The custom field columns were out of date and have just been rebuilt."
        : "Every custom field has its column for Power BI and other reporting tools.",
    };
  }
  if (check.state === "owner_mismatch") {
    return {
      ...base,
      state: "missing",
      hint: `Reporting views are owned by a different role (${check.owner}), so new custom fields can't get their columns. Run this as ${check.owner} or the server admin:`,
      code: check.fixSql,
    };
  }
  return { ...base, state: "missing", hint: `Couldn't check the reporting views: ${check.message}` };
}

const CLIENT_IP_HINTS: Record<SystemStatus["clientIp"], string> = {
  vercel: "Each visitor gets their own sign-in limit, using the address Vercel reports.",
  header: "Each visitor gets their own sign-in limit, using the address in CLIENT_IP_HEADER.",
  proxies: "Each visitor gets their own sign-in limit, using the address your proxy forwards.",
  shared:
    "Rate limits are shared: set TRUSTED_PROXIES. Until then, all visitors share one sign-in limit, so one person's failed attempts can lock others out for a minute. See docs/self-hosting.md.",
};
