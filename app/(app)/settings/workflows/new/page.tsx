// /settings/workflows/new: build a rule.

import type { Metadata } from "next";
import { connection } from "next/server";
import { WorkflowForm } from "@/components/workflows/workflow-form";
import { requireAdmin } from "@/lib/auth/session";
import * as workflows from "@/lib/services/workflows";

export const metadata: Metadata = { title: "New rule" };

export const instant = false;

export default async function NewWorkflowPage() {
  await connection();
  const { actor } = await requireAdmin();
  return <WorkflowForm workflow={null} catalog={await workflows.catalog(actor)} />;
}
