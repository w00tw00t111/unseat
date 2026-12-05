// Errors raised while reading an inbound webhook.

import { AppError } from "@/lib/errors";

/** The webhook signature is missing, wrong or too old. The route answers 401. */
export class InvalidWebhook extends AppError {
  constructor(message = "Invalid webhook signature") {
    super("InvalidWebhook", 401, message);
  }
}

/**
 * A correctly signed webhook for an event we don't handle (for example a
 * delivery report). The route answers 200 so the provider doesn't retry it.
 */
export class IgnoredWebhookEvent extends AppError {
  constructor(eventType: string) {
    super("IgnoredWebhookEvent", 200, `Ignored event: ${eventType}`);
  }
}

/** Outbound email isn't configured (no RESEND_API_KEY in production). */
export class EmailNotConfigured extends AppError {
  constructor() {
    super("EmailNotConfigured", 503, "Outbound email is not configured. Set RESEND_API_KEY.");
  }
}
