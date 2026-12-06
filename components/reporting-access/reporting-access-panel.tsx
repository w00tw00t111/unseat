"use client";

// The Settings, Reporting screen: whether the read-only login exists, how
// to connect, and the four changes an admin can make (create, rotate,
// share personal data, remove). Every change goes through a server action
// to lib/services/reporting-access.ts; this screen only shows the result.

import { Plus } from "lucide-react";
import { useId, useState, useTransition } from "react";
import {
  createReportingAccessAction,
  removeLegacyReportingAccessAction,
  removeReportingAccessAction,
  rotateReportingPasswordAction,
  setPiiSharedAction,
  type ReportingActionResult,
} from "@/app/(app)/settings/reporting/actions";
import { CopyButton } from "@/components/copy-button";
import { FormMessage } from "@/components/shell/form-controls";
import { fullDate } from "@/components/tickets/format";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import type { NewCredentials, ReportingStatus } from "@/lib/services/reporting-access";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./confirm-dialog";
import { ConnectionDetails } from "./connection-details";
import { FallbackSql } from "./fallback-sql";
import { LegacyRole } from "./legacy-role";
import { PasswordReveal } from "./password-reveal";
import { CARD, DANGER_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from "./styles";

/** What each personal-data view holds, in plain words. Unknown views show their name only. */
const PII_VIEW_LABELS: Record<string, string> = {
  tickets: "AI summaries, and each ticket's requester name and email",
  requesters: "Everyone's name, email and role, agents included",
  messages: "The text of every message, internal notes included",
  ticket_events: "Full ticket history, with the values the default view hides",
  ticket_custom: "Values of custom fields marked as personal data",
  custom_fields_flat: "The same personal custom field values, one row per value",
};

type Pending = "rotate" | "share" | "unshare" | "remove" | "remove-legacy" | null;

function StatusRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 sm:flex-nowrap sm:px-4">
      <dt className="w-full text-[0.76rem] text-muted-foreground sm:w-40 sm:shrink-0 sm:text-[0.8rem]">{label}</dt>
      <dd className="min-w-0 flex-1 text-[0.85rem]">{children}</dd>
    </div>
  );
}

function Pill({ tone, children }: { tone: "on" | "off" | "warn"; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[0.76rem] font-medium",
        tone === "on" && "bg-success-soft text-success",
        tone === "off" && "bg-secondary text-muted-foreground",
        tone === "warn" && "bg-warning-soft text-warning",
      )}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

/**
 * Someone else owns the generated custom field views, so the app can't add
 * columns for new fields. The SQL hands them back to the app's role.
 */
function ViewOwnerWarning({ sql }: { sql: string }) {
  return (
    <section aria-labelledby="reporting-owner-heading" className="mt-6 rounded-xl border border-warning/30 bg-warning-soft p-3 text-warning sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="max-w-xl">
          <h3 id="reporting-owner-heading" className="text-[0.92rem] font-medium">
            Custom field columns can&apos;t update
          </h3>
          <p className="mt-0.5 text-[0.82rem] leading-snug">
            Another database user owns reporting.ticket_custom, so new custom fields won&apos;t appear in Power BI. Run this as the
            database admin.
          </p>
        </div>
        <CopyButton value={sql} label="Copy fix SQL" />
      </div>
      <pre className="mt-2.5 overflow-x-auto rounded-lg border bg-card px-3 py-2 font-mono text-[0.76rem] text-foreground">{sql}</pre>
    </section>
  );
}

export function ReportingAccessPanel({ status, fallbackSql }: { status: ReportingStatus; fallbackSql: string }) {
  const ids = useId();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [reveal, setReveal] = useState<{ credentials: NewCredentials; rotated: boolean } | null>(null);
  const [confirm, setConfirm] = useState<Pending>(null);
  const [expires, setExpires] = useState(false);
  const [pending, start] = useTransition();

  const run = (work: () => Promise<ReportingActionResult>, rotated = false) =>
    start(async () => {
      const result = await work();
      setMessage({ ok: result.ok, text: result.message });
      setConfirm(null);
      if (result.ok && result.credentials) setReveal({ credentials: result.credentials, rotated });
      if (result.ok && !result.credentials) setReveal(null);
    });

  const date = (iso: string | null, fallback: string) => (iso ? fullDate(iso, status.timezone) : fallback);
  const lastSet = status.rotatedAt ?? status.createdAt;

  return (
    <div>
      {reveal && (
        <PasswordReveal
          key={reveal.credentials.password}
          credentials={reveal.credentials}
          rotated={reveal.rotated}
          timezone={status.timezone}
          onDone={() => setReveal(null)}
        />
      )}
      {message && !reveal && (
        <div className="mb-4">
          <FormMessage tone={message.ok ? "success" : "error"}>{message.text}</FormMessage>
        </div>
      )}

      {status.legacy && (
        <LegacyRole
          legacy={status.legacy}
          newRoleName={status.roleName}
          newRoleExists={status.roleExists}
          canManageRoles={status.canManageRoles}
          pending={pending}
          onRemove={() => setConfirm("remove-legacy")}
        />
      )}

      <section aria-labelledby={`${ids}-status`}>
        <div className="mb-2.5 flex flex-wrap items-end justify-between gap-3">
          <h3 id={`${ids}-status`} className="text-[0.95rem] font-medium">
            Reporting login
          </h3>
          {!status.roleExists && status.canManageRoles && (
            <button type="button" className={PRIMARY_BUTTON} disabled={pending} onClick={() => run(createReportingAccessAction)}>
              <Plus aria-hidden className="size-4" />
              {pending ? "Creating…" : "Create reporting access"}
            </button>
          )}
        </div>
        <dl className={`${CARD} divide-y`}>
          <StatusRow label="Status">
            {status.roleExists ? <Pill tone="on">Active</Pill> : <Pill tone="off">Not set up</Pill>}
            <span className="ml-2 font-mono text-[0.8rem] text-muted-foreground">{status.roleName}</span>
          </StatusRow>
          <StatusRow label="Personal data">
            {status.piiShared ? <Pill tone="warn">Shared</Pill> : <Pill tone="off">Not shared</Pill>}
          </StatusRow>
          {status.roleExists && (
            <>
              <StatusRow label="Password last set">{date(lastSet, "Set outside Unseat")}</StatusRow>
              <StatusRow label="Password expires">{date(status.expiresAt, "Never")}</StatusRow>
            </>
          )}
          <StatusRow label="App can manage logins">
            {status.canManageRoles ? "Yes" : "No, the database user can't create roles"}
          </StatusRow>
        </dl>
      </section>

      {status.roleExists && status.canManageRoles && (
        <section aria-labelledby={`${ids}-manage`} className="mt-6">
          <h3 id={`${ids}-manage`} className="mb-2.5 text-[0.95rem] font-medium">
            Manage access
          </h3>
          <div className={`${CARD} divide-y`}>
            <div className="flex flex-wrap items-center gap-3 px-3 py-2.5 sm:px-4">
              <div className="min-w-0 flex-1">
                <label htmlFor={`${ids}-pii`} className="text-[0.88rem] font-medium">
                  Share personal data
                </label>
                <p className="text-[0.8rem] text-muted-foreground">Names, emails and message text, in the reporting_pii views.</p>
              </div>
              <Switch
                id={`${ids}-pii`}
                checked={status.piiShared}
                disabled={pending}
                onCheckedChange={(on) => setConfirm(on ? "share" : "unshare")}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3 px-3 py-2.5 sm:px-4">
              <div className="min-w-0 flex-1">
                <p className="text-[0.88rem] font-medium">Password</p>
                <p className="text-[0.8rem] text-muted-foreground">Set a new one if it leaked or someone left. The old one stops working at once.</p>
              </div>
              <button type="button" className={SECONDARY_BUTTON} disabled={pending} onClick={() => setConfirm("rotate")}>
                Rotate password
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-3 px-3 py-2.5 sm:px-4">
              <div className="min-w-0 flex-1">
                <p className="text-[0.88rem] font-medium">Remove access</p>
                <p className="text-[0.8rem] text-muted-foreground">Deletes the login. Reports that use it stop refreshing.</p>
              </div>
              <button type="button" className={DANGER_BUTTON} disabled={pending} onClick={() => setConfirm("remove")}>
                Remove access
              </button>
            </div>
          </div>
        </section>
      )}

      {status.views.fixSql && <ViewOwnerWarning sql={status.views.fixSql} />}

      <ConnectionDetails details={status.connection} />
      {!status.canManageRoles && <FallbackSql sql={fallbackSql} />}

      <ConfirmDialog
        open={confirm === "share"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title="Share personal data?"
        description="Anyone with the reporting login can then read these views, and any personal data views added later:"
        confirmLabel="Share personal data"
        pending={pending}
        onConfirm={() => run(() => setPiiSharedAction({ shared: true }))}
      >
        <ul aria-label="Views that become visible" className="grid gap-1.5 rounded-lg border bg-card p-3">
          {status.piiViews.map((view) => (
            <li key={view} className="text-[0.82rem] leading-snug">
              <span className="font-mono text-[0.78rem]">reporting_pii.{view}</span>
              {PII_VIEW_LABELS[view] && <span className="block text-muted-foreground">{PII_VIEW_LABELS[view]}</span>}
            </li>
          ))}
        </ul>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirm === "unshare"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title="Stop sharing personal data?"
        description="The reporting login loses access to every reporting_pii view at once. Power BI reports that load them fail on their next refresh."
        confirmLabel="Stop sharing"
        pending={pending}
        onConfirm={() => run(() => setPiiSharedAction({ shared: false }))}
      />

      <ConfirmDialog
        open={confirm === "rotate"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title="Rotate the password?"
        description="The current password stops working now. Power BI fails to refresh until you enter the new one in its data source credentials."
        confirmLabel="Rotate password"
        pending={pending}
        onConfirm={() => run(() => rotateReportingPasswordAction({ expiresIn90Days: expires }), true)}
      >
        <label htmlFor={`${ids}-expires`} className="flex items-center gap-2.5 text-[0.85rem]">
          <Checkbox id={`${ids}-expires`} checked={expires} onCheckedChange={(on) => setExpires(on === true)} />
          Expires in 90 days
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirm === "remove"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title="Remove reporting access?"
        description={`This revokes every grant and deletes the ${status.roleName} login. Reports that use it stop refreshing. You can create a new login later.`}
        confirmLabel="Remove access"
        destructive
        pending={pending}
        onConfirm={() => run(removeReportingAccessAction)}
      />

      {status.legacy && (
        <ConfirmDialog
          open={confirm === "remove-legacy"}
          onOpenChange={(open) => !open && setConfirm(null)}
          title="Remove the old shared login?"
          description={`${status.legacy.roleName} loses access to this database now, and reports that still use it stop refreshing. If another database on this server still uses it, it keeps working there; otherwise it's deleted.`}
          confirmLabel="Remove old login"
          destructive
          pending={pending}
          onConfirm={() => run(removeLegacyReportingAccessAction)}
        />
      )}
    </div>
  );
}
