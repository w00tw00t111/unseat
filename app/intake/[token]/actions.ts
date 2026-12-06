"use server";

// The intake form's one action. Public: no session. The token in the form is
// checked by the service (lib/services/runbook-intake.ts), which also
// rate-limits, cleans every value and catches bots.

import { headers } from "next/headers";
import { CLIENT_IP_HEADER_NAME } from "@/lib/auth/client-ip";
import { submitIntake, type SubmitResult } from "@/lib/services/runbook-intake";

export type IntakeState = { result: SubmitResult | null; values: Record<string, string> };

const FIELDS = [
  "kind",
  "name",
  "title",
  "department",
  "managerName",
  "managerEmail",
  "location",
  "employmentType",
  "date",
  "cutoffTime",
  "personalEmail",
  "equipment",
  "notes",
  "hrName",
  "hrEmail",
  "website",
] as const;

export async function submitIntakeAction(token: string, _prev: IntakeState, formData: FormData): Promise<IntakeState> {
  // Only text values, only the fields the form has; anything else is ignored.
  const values: Record<string, string> = {};
  for (const field of FIELDS) {
    const value = formData.get(field);
    if (typeof value === "string") values[field] = value.slice(0, 5000);
  }
  // Only the proxy's own header, never X-Forwarded-For (lib/auth/client-ip.ts).
  const clientIp = (await headers()).get(CLIENT_IP_HEADER_NAME) || null;
  try {
    const result = await submitIntake(token, clientIp, values);
    return { result, values: result.status === "invalid" ? values : {} };
  } catch (err) {
    console.error("[intake] submission failed:", err instanceof Error ? err.message : "unknown error");
    return { result: { status: "invalid", issues: { _: "Something went wrong on our side. Try again in a minute." } }, values };
  }
}
