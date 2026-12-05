// /settings/sla/new: add an SLA policy.

import type { Metadata } from "next";
import { connection } from "next/server";
import { PolicyForm } from "@/components/sla/policy-form";
import { requireAdmin } from "@/lib/auth/session";
import * as sla from "@/lib/services/sla";
import * as workflows from "@/lib/services/workflows";

export const metadata: Metadata = { title: "New SLA policy" };

export const instant = false;

export default async function NewPolicyPage() {
  await connection();
  const { actor } = await requireAdmin();
  const [settings, catalog] = await Promise.all([sla.getSettings(actor), workflows.catalog(actor)]);
  return <PolicyForm policy={null} calendars={settings.calendars} catalog={catalog} />;
}
