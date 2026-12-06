// /settings/runbooks/new?kind=onboarding: a new template, starting with one step.

import type { Metadata } from "next";
import { connection } from "next/server";
import { TemplateEditor } from "@/components/runbook-settings/template-editor";
import { requireAdmin } from "@/lib/auth/session";
import { editorOptions } from "../editor-options";

export const metadata: Metadata = { title: "New runbook template" };
export const instant = false;

export default async function NewRunbookTemplatePage({ searchParams }: PageProps<"/settings/runbooks/new">) {
  await connection();
  const { actor } = await requireAdmin();
  const { kind } = await searchParams;
  const options = await editorOptions(actor);
  return <TemplateEditor template={null} kind={kind === "offboarding" ? "offboarding" : "onboarding"} options={options} viewingVersion={null} />;
}
