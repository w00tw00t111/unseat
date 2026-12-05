// Demo custom fields for the setup wizard's "Add sample data" option.
//
// Two dropdowns an IT helpdesk would really use, both fillable by the AI.
// The option values match what seedDemoTickets sets on the sample tickets,
// which is why the wizard seeds fields first.
// Safe to run twice: a field whose key already exists is left alone.

import "server-only";
import { inArray } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { fieldDefinitions } from "@/lib/db/schema";
import { save } from "./fields";

const DEMO_FIELDS = [
  {
    key: "affected_app",
    label: "Affected app",
    description: "The app the requester has trouble with. Leave empty if it isn't about one app.",
    options: [
      { value: "outlook", label: "Outlook" },
      { value: "teams", label: "Teams" },
      { value: "vpn", label: "VPN" },
      { value: "sharepoint", label: "SharePoint" },
      { value: "payroll", label: "Payroll" },
    ],
  },
  {
    key: "device_type",
    label: "Device type",
    description: "The kind of device the problem is on, if the requester says.",
    options: [
      { value: "laptop", label: "Laptop" },
      { value: "desktop", label: "Desktop" },
      { value: "phone", label: "Phone" },
      { value: "tablet", label: "Tablet" },
      { value: "printer", label: "Printer" },
    ],
  },
] as const;

export async function seedDemoFields(actor: Actor): Promise<{ created: number }> {
  assertCan(actor, "fields.manage");
  const existing = await getDb()
    .select({ key: fieldDefinitions.key })
    .from(fieldDefinitions)
    .where(inArray(fieldDefinitions.key, DEMO_FIELDS.map((f) => f.key)));
  const have = new Set(existing.map((f) => f.key));

  let created = 0;
  for (const field of DEMO_FIELDS) {
    if (have.has(field.key)) continue;
    // Through the service, so the keys come out the normal way and the
    // admin audit log records who added them.
    await save(actor, {
      label: field.label,
      description: field.description,
      type: "dropdown",
      options: field.options.map((o) => ({ ...o })),
      aiFillable: true,
    });
    created++;
  }
  return { created };
}
