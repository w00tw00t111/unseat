// /settings/sla/[id]: edit one SLA policy.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { PolicyForm } from "@/components/sla/policy-form";
import { requireAdmin } from "@/lib/auth/session";
import * as sla from "@/lib/services/sla";
import * as workflows from "@/lib/services/workflows";

export const metadata: Metadata = { title: "SLA policy" };

export const instant = false;

export default async function PolicyPage({ params }: PageProps<"/settings/sla/[id]">) {
  await connection();
  const { actor } = await requireAdmin();
  const { id } = await params;
  const [settings, catalog] = await Promise.all([sla.getSettings(actor), workflows.catalog(actor)]);
  const policy = settings.policies.find((p) => p.id === id);
  if (!policy) notFound();
  return <PolicyForm policy={policy} calendars={settings.calendars} catalog={catalog} />;
}
