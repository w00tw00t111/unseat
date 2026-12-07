// /settings/runbooks/[id]: edit a template's steps. ?version=2 shows an
// older version, read-only, with a way to bring its steps back.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { TemplateEditor } from "@/components/runbook-settings/template-editor";
import { requireAdmin } from "@/lib/auth/session";
import { NotFound } from "@/lib/errors";
import * as templates from "@/lib/services/runbook-templates";
import { editorOptions } from "../editor-options";

export const metadata: Metadata = { title: "Edit runbook template" };
export const instant = false;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function EditRunbookTemplatePage({ params, searchParams }: PageProps<"/settings/runbooks/[id]">) {
  await connection();
  const { actor } = await requireAdmin();
  const { id } = await params;
  const { version } = await searchParams;
  if (!UUID.test(id)) notFound();
  const asked = typeof version === "string" && /^\d+$/.test(version) ? Number(version) : undefined;
  const [template, options] = await Promise.all([
    templates.getTemplate(actor, { id, version: asked }).catch((err) => {
      if (err instanceof NotFound) return null;
      throw err;
    }),
    editorOptions(actor),
  ]);
  if (!template) notFound();
  const viewingVersion = asked && asked !== template.version ? asked : null;
  // key: a fresh editor when moving to another template or to an older
  // version. Not on a save that makes a new version: the editor loads that
  // itself, so its "Saved as version N" message survives.
  return <TemplateEditor key={`${template.id}:${viewingVersion ?? "current"}`} template={template} kind={template.kind} options={options} viewingVersion={viewingVersion} />;
}
