// /settings/reporting: the read-only database login for Power BI and other
// BI tools (docs/power-bi.md). Admins only, like every settings page.

import type { Metadata } from "next";
import { connection } from "next/server";
import { ReportingAccessPanel } from "@/components/reporting-access/reporting-access-panel";
import { requireAdmin } from "@/lib/auth/session";
import * as reportingAccess from "@/lib/services/reporting-access";

export const metadata: Metadata = { title: "Reporting" };
export const instant = false;

export default async function ReportingSettingsPage() {
  await connection();
  const { actor } = await requireAdmin();
  const [status, fallbackSql] = await Promise.all([reportingAccess.getStatus(actor), reportingAccess.fallbackSql(actor)]);

  return (
    <section aria-labelledby="reporting-page-heading">
      <h2 id="reporting-page-heading" className="text-lg">
        Reporting
      </h2>
      <p className="mt-1 mb-5 max-w-xl text-[0.88rem] text-muted-foreground">
        A read-only database login for Power BI, Excel or any BI tool. It sees the reporting views only: ticket numbers,
        times, SLAs and custom fields, without names, emails or message text unless you share personal data.
      </p>
      <ReportingAccessPanel status={status} fallbackSql={fallbackSql} />
    </section>
  );
}
