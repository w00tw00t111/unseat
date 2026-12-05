// /settings/workflows/[id]: edit one rule, check it against recent tickets.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { WorkflowForm } from "@/components/workflows/workflow-form";
import { requireAdmin } from "@/lib/auth/session";
import { NotFound } from "@/lib/errors";
import * as workflows from "@/lib/services/workflows";

export const metadata: Metadata = { title: "Edit rule" };

export const instant = false;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function EditWorkflowPage({ params }: PageProps<"/settings/workflows/[id]">) {
  await connection();
  const { actor } = await requireAdmin();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [workflow, catalog] = await Promise.all([
    workflows.get(actor, { id }).catch((err) => {
      if (err instanceof NotFound) return null;
      throw err;
    }),
    workflows.catalog(actor),
  ]);
  if (!workflow) notFound();
  // key: a fresh form when moving between rules.
  return <WorkflowForm key={workflow.id} workflow={workflow} catalog={catalog} />;
}
