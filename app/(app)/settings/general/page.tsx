// /settings/general: organisation name, support address, helpdesk name, time zone.

import type { Metadata } from "next";
import { connection } from "next/server";
import { requireAdmin } from "@/lib/auth/session";
import * as settings from "@/lib/services/settings";
import { GeneralForm } from "./general-form";

export const metadata: Metadata = { title: "General settings" };
export const instant = false;

export default async function GeneralSettingsPage() {
  await connection();
  const { actor } = await requireAdmin();
  const initial = await settings.getGeneral(actor);

  return (
    <section aria-labelledby="general-heading" className="enter">
      <h2 id="general-heading" className="text-lg">
        General
      </h2>
      <p className="mt-1 mb-5 text-[0.88rem] text-muted-foreground">Who you are and where customers reach you.</p>
      <GeneralForm initial={initial} />
    </section>
  );
}
