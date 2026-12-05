// /settings/fields: the custom fields on every ticket (admins only; the
// settings layout checks that).

import type { Metadata } from "next";
import { connection } from "next/server";
import { FieldsManager } from "@/components/fields/fields-manager";
import { requireAdmin } from "@/lib/auth/session";
import * as fields from "@/lib/services/fields";

export const metadata: Metadata = { title: "Fields" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function FieldsSettingsPage() {
  await connection();
  const { actor } = await requireAdmin();
  const list = await fields.list(actor, { entity: "ticket", includeArchived: true });
  return <FieldsManager fields={list} />;
}
