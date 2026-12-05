// /settings/workflows: the admin's rules, in run order (admins only; the
// settings layout checks that).

import type { Metadata } from "next";
import { connection } from "next/server";
import { WorkflowsManager } from "@/components/workflows/workflows-manager";
import { requireAdmin } from "@/lib/auth/session";
import * as workflows from "@/lib/services/workflows";

export const metadata: Metadata = { title: "Workflows" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function WorkflowsPage() {
  await connection();
  const { actor } = await requireAdmin();
  return <WorkflowsManager workflows={await workflows.list(actor)} />;
}
