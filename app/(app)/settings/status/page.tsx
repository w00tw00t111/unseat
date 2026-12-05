// /settings/status: the same integration checks as /setup, for admins later on.

import type { Metadata } from "next";
import { connection } from "next/server";
import { StatusPanel } from "@/app/setup/status-panel";
import { requireAdmin } from "@/lib/auth/session";
import * as system from "@/lib/services/system";

export const metadata: Metadata = { title: "Status" };
export const instant = false;

export default async function StatusSettingsPage() {
  await connection();
  await requireAdmin();
  const status = await system.getStatus();

  return (
    <section aria-labelledby="status-page-heading">
      <h2 id="status-page-heading" className="text-lg">
        Status
      </h2>
      <p className="mt-1 mb-5 text-[0.88rem] text-muted-foreground">
        What&apos;s connected, and how to fix what isn&apos;t. Changes to environment variables need a redeploy.
      </p>
      <StatusPanel status={status} />
    </section>
  );
}
