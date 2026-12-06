// The shared `unseat_reporting` login from before v1.4 can still read this
// database. Explains why to switch and offers to retire it here.

import type { LegacyRoleStatus } from "@/lib/services/reporting-access-legacy";
import { DANGER_BUTTON } from "./styles";

export function LegacyRole({
  legacy,
  newRoleName,
  newRoleExists,
  canManageRoles,
  pending,
  onRemove,
}: {
  legacy: LegacyRoleStatus;
  newRoleName: string;
  newRoleExists: boolean;
  canManageRoles: boolean;
  pending: boolean;
  onRemove: () => void;
}) {
  return (
    <section aria-labelledby="reporting-legacy-heading" className="mb-6 rounded-xl border border-warning/30 bg-warning-soft p-3 text-warning sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-xl flex-1">
          <h3 id="reporting-legacy-heading" className="text-[0.92rem] font-medium">
            Set up by hand before v1.4
          </h3>
          <p className="mt-0.5 text-[0.82rem] leading-snug">
            The shared login <span className="font-mono text-[0.78rem]">{legacy.roleName}</span> can read this database
            {legacy.piiShared ? ", personal data included" : ""}. Every database now gets its own login, so one login can never
            read another database on the same server. {newRoleExists ? "Switch" : "Create access below, switch"} Power BI to the user{" "}
            <span className="font-mono text-[0.78rem]">{newRoleName}</span>, then remove the old login.
          </p>
          {!canManageRoles && (
            <p className="mt-1.5 text-[0.82rem] leading-snug">
              To remove it, ask the database admin to run{" "}
              <code className="font-mono text-[0.78rem]">drop owned by &quot;{legacy.roleName}&quot;;</code> in this database.
            </p>
          )}
        </div>
        {canManageRoles && (
          <button type="button" className={DANGER_BUTTON} disabled={pending} onClick={onRemove}>
            Remove old login
          </button>
        )}
      </div>
    </section>
  );
}
