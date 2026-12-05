// Pick the email driver for this install.
//
// EMAIL_DRIVER=capture -> write outbound mail to .data/outbox (dev, tests, demos)
// EMAIL_DRIVER=resend  -> send with Resend
// unset                -> Resend if RESEND_API_KEY is set; otherwise capture
//                         outside production, and "not configured" in production
//                         (sending throws EmailNotConfigured; the status page
//                         already shows outbound email as off).

import "server-only";
import { createCaptureEmailAdapter } from "./capture";
import { EmailNotConfigured } from "./errors";
import { createResendEmailAdapter } from "./resend";
import type { EmailAdapter } from "./types";

export function getEmailAdapter(): EmailAdapter {
  const driver = process.env.EMAIL_DRIVER;
  if (driver === "capture") return createCaptureEmailAdapter();
  if (driver === "resend" || process.env.RESEND_API_KEY) return createResendEmailAdapter();
  if (process.env.NODE_ENV !== "production") return createCaptureEmailAdapter();
  return {
    send: async () => {
      throw new EmailNotConfigured();
    },
    parseInbound: async () => {
      throw new EmailNotConfigured();
    },
  };
}

/**
 * Whether outbound email can be sent at all (same rules as getEmailAdapter).
 * Lets pages hide email-only options, like magic links, without try/catch.
 */
export function isEmailConfigured(): boolean {
  const driver = process.env.EMAIL_DRIVER;
  if (driver === "capture") return true;
  if (driver === "resend") return Boolean(process.env.RESEND_API_KEY);
  return Boolean(process.env.RESEND_API_KEY) || process.env.NODE_ENV !== "production";
}

/** The adapter that reads Resend webhooks, whatever the outbound driver is. */
export function getInboundWebhookAdapter(): EmailAdapter {
  return createResendEmailAdapter();
}
