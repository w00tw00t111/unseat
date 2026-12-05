// /settings/sla: SLA policies and business calendars (admins only; the
// settings layout checks that).

import type { Metadata } from "next";
import { connection } from "next/server";
import { SlaManager } from "@/components/sla/sla-manager";
import { requireAdmin } from "@/lib/auth/session";
import * as sla from "@/lib/services/sla";

export const metadata: Metadata = { title: "SLAs" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function SlaSettingsPage() {
  await connection();
  const { actor } = await requireAdmin();
  return <SlaManager settings={await sla.getSettings(actor)} />;
}
