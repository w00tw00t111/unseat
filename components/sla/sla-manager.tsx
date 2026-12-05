"use client";

// /settings/sla: policies in the order they're checked, then the business
// calendars they count time in. The default policy is always last and can't
// be moved or switched off: it catches every ticket nothing else matches.
// Moves and switches show at once and save in the background; if saving
// fails, the saved state comes back.

import { ArrowDown, ArrowUp, CalendarClock, Plus, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { reorderPoliciesAction, savePolicyAction } from "@/app/(app)/settings/sla/actions";
import { Switch } from "@/components/ui/switch";
import { targetDuration } from "@/components/tickets/sla-format";
import type { CalendarDto, SlaPolicyDto, SlaSettingsDto } from "@/lib/services/sla";
import { fieldsUsed } from "@/lib/workflows/conditions";
import { cn } from "@/lib/utils";
import { hoursSummary } from "./hours-summary";

const PRIMARY_LINK =
  "press inline-flex h-11 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[color-mix(in_oklch,var(--primary),var(--background)_12%)]";
const SECONDARY_LINK =
  "press inline-flex h-11 items-center gap-1.5 rounded-lg border bg-card px-3.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary";
const ICON_BUTTON =
  "press grid size-11 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-30 sm:size-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";

function matchSummary(policy: SlaPolicyDto): string {
  if (policy.isDefault) return "Every ticket no policy above matches";
  const fields = fieldsUsed(policy.conditions);
  if (fields.length === 0) return "Every ticket";
  return `Tickets matching ${fields.length === 1 ? "1 field" : `${fields.length} fields`}`;
}

/** The urgent and normal targets: enough to recognise a policy at a glance. */
function targetSummary(policy: SlaPolicyDto, dayMinutes: number): string {
  const t = (p: "urgent" | "normal") =>
    `${p === "urgent" ? "Urgent" : "Normal"} ${targetDuration(policy.targets[p].firstResponseMinutes, dayMinutes)} / ${targetDuration(policy.targets[p].resolutionMinutes, dayMinutes)}`;
  return `${t("urgent")} · ${t("normal")}`;
}

export function SlaManager({ settings }: { settings: SlaSettingsDto }) {
  const { calendars } = settings;
  const savedKey = settings.policies.map((p) => `${p.id}:${p.enabled}:${p.updatedAt}`).join();
  const [list, setList] = useState(settings.policies);
  const [listKey, setListKey] = useState(savedKey);
  if (listKey !== savedKey) {
    setListKey(savedKey);
    setList(settings.policies);
  }
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [, start] = useTransition();

  const custom = list.filter((p) => !p.isDefault);
  const fallback = list.find((p) => p.isDefault);
  const calendarFor = (p: SlaPolicyDto): CalendarDto | undefined => calendars.find((c) => c.id === p.calendarId) ?? calendars[0];

  const move = (from: number, to: number) => {
    const next = [...custom];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    setList([...next, ...(fallback ? [fallback] : [])]);
    start(async () => {
      const result = await reorderPoliciesAction(next.map((p) => p.id));
      setStatus({ ok: result.ok, text: result.ok ? `Moved "${item.name}"` : result.message });
      if (!result.ok) setList(settings.policies);
    });
  };

  const toggle = (policy: SlaPolicyDto, enabled: boolean) => {
    setList((current) => current.map((p) => (p.id === policy.id ? { ...p, enabled } : p)));
    start(async () => {
      const result = await savePolicyAction({ ...policy, enabled });
      setStatus({ ok: result.ok, text: result.ok ? `"${policy.name}" is ${enabled ? "on" : "off"}` : result.message });
      if (!result.ok) setList(settings.policies);
    });
  };

  const rows = [...custom, ...(fallback ? [fallback] : [])];

  return (
    <div className="grid gap-8">
      <section aria-labelledby="sla-policies">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div className="max-w-xl">
            <h2 id="sla-policies" className="text-lg">SLA policies</h2>
            <p className="mt-1 text-[0.88rem] text-muted-foreground">
              Response and resolution targets per priority, counted in business hours. The first policy that matches a ticket applies.
            </p>
          </div>
          <Link href="/settings/sla/new" className={PRIMARY_LINK}>
            <Plus aria-hidden className="size-4" />
            New policy
          </Link>
        </div>

        <p className="sr-only" role="status">
          {status?.text}
        </p>
        {status && !status.ok && <p className="mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-[0.82rem] text-destructive">{status.text}</p>}

        <ol aria-label="Policies, in the order they're checked" className="divide-y rounded-xl border bg-card">
          {rows.map((policy, index) => {
            const calendar = calendarFor(policy);
            return (
              <li
                key={policy.id}
                className={cn("flex items-center gap-2 px-2 py-2.5 sm:gap-3 sm:px-3", !policy.enabled && "text-muted-foreground")}
              >
                <span className="hidden w-5 text-right font-mono text-[0.72rem] text-muted-foreground tabular-nums sm:block" aria-hidden>
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <Link
                      href={`/settings/sla/${policy.id}`}
                      className={cn("truncate text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:underline", policy.enabled && "text-foreground")}
                    >
                      {policy.name}
                    </Link>
                    {policy.isDefault && !/default/i.test(policy.name) && (
                      <span className="inline-flex items-center gap-1 text-[0.72rem] text-muted-foreground">
                        <ShieldCheck aria-hidden className="size-3" />
                        Default
                      </span>
                    )}
                    <span className="text-[0.75rem] text-muted-foreground">{matchSummary(policy)}</span>
                  </p>
                  <p className="mt-0.5 text-[0.78rem] text-muted-foreground tabular-nums">
                    {targetSummary(policy, calendar?.dayMinutes ?? 540)}
                    {calendar ? ` · ${calendar.name}` : ""}
                  </p>
                </div>
                {policy.isDefault ? (
                  // Keeps the columns lined up with the rows above.
                  <span className="w-[5.5rem] shrink-0 sm:w-[6.75rem]" aria-hidden />
                ) : (
                  <>
                    <div className="flex items-center">
                      <button type="button" className={ICON_BUTTON} disabled={index === 0} onClick={() => move(index, index - 1)} aria-label={`Move "${policy.name}" up`}>
                        <ArrowUp aria-hidden className="size-4" />
                      </button>
                      <button
                        type="button"
                        className={ICON_BUTTON}
                        disabled={index === custom.length - 1}
                        onClick={() => move(index, index + 1)}
                        aria-label={`Move "${policy.name}" down`}
                      >
                        <ArrowDown aria-hidden className="size-4" />
                      </button>
                    </div>
                    <label className="grid size-11 cursor-pointer place-items-center sm:size-auto sm:px-1">
                      <Switch checked={policy.enabled} onCheckedChange={(on) => toggle(policy, on)} aria-label={`"${policy.name}" is on`} />
                    </label>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      </section>

      <section aria-labelledby="sla-calendars">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div className="max-w-xl">
            <h2 id="sla-calendars" className="text-lg">Business hours</h2>
            <p className="mt-1 text-[0.88rem] text-muted-foreground">
              When the clock runs. Time outside these hours, on holidays and while a ticket is pending doesn&apos;t count.
            </p>
          </div>
          <Link href="/settings/sla/calendars/new" className={SECONDARY_LINK}>
            <Plus aria-hidden className="size-4" />
            New calendar
          </Link>
        </div>
        <ul aria-label="Calendars" className="divide-y rounded-xl border bg-card">
          {calendars.map((calendar) => {
            const used = list.filter((p) => (p.calendarId ?? calendars[0]?.id) === calendar.id).length;
            return (
              <li key={calendar.id} className="flex items-center gap-3 px-3 py-2.5">
                <CalendarClock aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/settings/sla/calendars/${calendar.id}`}
                    className="text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:underline"
                  >
                    {calendar.name}
                  </Link>
                  <p className="mt-0.5 text-[0.78rem] text-muted-foreground">
                    {hoursSummary(calendar.weeklyHours)} · {calendar.timezone}
                    {calendar.holidays.length > 0 && ` · ${calendar.holidays.length} holiday${calendar.holidays.length === 1 ? "" : "s"}`}
                  </p>
                </div>
                <span className="text-[0.75rem] text-muted-foreground tabular-nums">
                  {used === 0 ? "Not used" : `${used} polic${used === 1 ? "y" : "ies"}`}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
