// Host, database, user and SSL for Power BI's "PostgreSQL database" dialog,
// each with a copy button. Never the app's own login.

import { CopyButton } from "@/components/copy-button";
import type { ConnectionDetails as Details } from "@/lib/reporting/connection";
import { cn } from "@/lib/utils";
import { CARD } from "./styles";

function Row({ label, value, copy }: { label: string; value: string; copy?: boolean }) {
  // Values to paste are monospace; plain advice (the SSL row) reads as text.
  return (
    <div className="flex min-h-12 items-center gap-3 px-3 py-1.5 sm:px-4">
      {/* Label above the value on a phone, beside it from sm up. */}
      <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-3">
        <dt className="text-[0.76rem] text-muted-foreground sm:w-24 sm:shrink-0 sm:text-[0.8rem]">{label}</dt>
        <dd className={cn("min-w-0 truncate sm:flex-1", copy ? "font-mono text-[0.82rem]" : "text-[0.85rem]")} title={value}>
          {value}
        </dd>
      </div>
      {copy && <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />}
    </div>
  );
}

export function ConnectionDetails({ details }: { details: Details | null }) {
  return (
    <section aria-labelledby="reporting-connection-heading" className="mt-6">
      <h3 id="reporting-connection-heading" className="text-[0.95rem] font-medium">
        Connection details
      </h3>
      <p className="mt-0.5 mb-2.5 text-[0.82rem] text-muted-foreground">
        In Power BI Desktop: Get data, PostgreSQL database. Choose Import, then sign in with Database credentials.
      </p>
      {details ? (
        <>
          <dl className={`${CARD} divide-y`}>
            <Row label="Server" value={details.server} copy />
            <Row label="Database" value={details.database} copy />
            <Row label="User" value={details.user} copy />
            <Row label="SSL" value={details.sslRequired ? "Required (keep encryption on)" : "Off (local database: when Power BI offers to connect without encryption, choose OK)"} />
          </dl>
          {details.hostIsInternal && (
            <p className="mt-2 rounded-lg bg-warning-soft px-3 py-2 text-[0.8rem] leading-snug text-warning">
              <span className="font-medium">{details.host}</span> is the address the app uses inside its own network. Power BI
              needs the address your database is reachable at, usually through an on-premises data gateway. Keep port{" "}
              {details.port} off the public internet.
            </p>
          )}
        </>
      ) : (
        <p className={`${CARD} px-4 py-3 text-[0.82rem] text-muted-foreground`}>No database URL is set, so there&apos;s nothing to connect to yet.</p>
      )}
    </section>
  );
}
