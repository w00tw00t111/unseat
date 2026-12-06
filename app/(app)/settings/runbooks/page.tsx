// /settings/runbooks: the onboarding and offboarding templates (their steps,
// versions and archive), and the HR intake links handed to HR or a client.

import type { Metadata } from "next";
import { connection } from "next/server";
import { IntakeLinks } from "@/components/runbook-settings/intake-links";
import { TemplateList } from "@/components/runbook-settings/template-list";
import { requireAdmin } from "@/lib/auth/session";
import * as intake from "@/lib/services/runbook-intake";
import * as templates from "@/lib/services/runbook-templates";

export const metadata: Metadata = { title: "Runbooks" };
export const instant = false;

export default async function RunbooksSettingsPage() {
  await connection();
  const { actor } = await requireAdmin();
  const [all, links] = await Promise.all([templates.listTemplates(actor, { includeArchived: true }), intake.listIntakeLinks(actor)]);
  return (
    <div className="grid gap-10">
      <TemplateList templates={all} />
      <IntakeLinks links={links} templates={all.filter((t) => !t.archived)} />
    </div>
  );
}
