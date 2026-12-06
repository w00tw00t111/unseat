// One word for where a ticket stands against its SLA, for conditions
// ("SLA is breaching soon") in views, workflows and SLA policies.
//
// The same definition is written twice: here for the JS evaluator, and as
// SQL in conditions-sql.ts (slaStatusSql). A shared test checks they agree.
// It matches the inbox's SLA filters (slaFilter in lib/services/tickets.ts):
//
// 1. breached: a clock that's still open (first response not sent, or the
//    ticket not resolved or closed) was marked breached, or is past due and
//    not paused.
// 2. breaching_soon: not breached; not paused; an open clock not marked
//    breached is past its warning point (75%) but not yet due.
// 3. on_track: none of the above; not paused; an open clock has a due date.
// 4. met: no open clock with a due date, and at least one target was met on
//    time (first response, or resolution while resolved or closed).
// Anything else (paused, missed, no SLA at all) has no status: "is empty".

export const SLA_STATUSES = ["on_track", "breaching_soon", "breached", "met"] as const;
export type SlaStatus = (typeof SLA_STATUSES)[number];

/** The ticket columns the status is computed from. */
export type SlaStatusColumns = {
  status: string;
  firstResponseAt: Date | null;
  firstResponseDueAt: Date | null;
  firstResponseWarnAt: Date | null;
  firstResponseBreached: boolean;
  resolvedAt: Date | null;
  resolutionDueAt: Date | null;
  resolutionWarnAt: Date | null;
  resolutionBreached: boolean;
  slaPausedAt: Date | null;
};

type Clock = { open: boolean; dueAt: Date | null; warnAt: Date | null; breached: boolean; metOnTime: boolean };

function clocks(t: SlaStatusColumns): Clock[] {
  const resolvedOrClosed = t.status === "resolved" || t.status === "closed";
  return [
    {
      open: t.firstResponseAt === null,
      dueAt: t.firstResponseDueAt,
      warnAt: t.firstResponseWarnAt,
      breached: t.firstResponseBreached,
      metOnTime: t.firstResponseAt !== null && t.firstResponseDueAt !== null && t.firstResponseAt <= t.firstResponseDueAt,
    },
    {
      open: !resolvedOrClosed,
      dueAt: t.resolutionDueAt,
      warnAt: t.resolutionWarnAt,
      breached: t.resolutionBreached,
      metOnTime: resolvedOrClosed && t.resolvedAt !== null && t.resolutionDueAt !== null && t.resolvedAt <= t.resolutionDueAt,
    },
  ];
}

export function slaStatusOf(t: SlaStatusColumns, now: Date): SlaStatus | null {
  const paused = t.slaPausedAt !== null;
  const at = now.getTime();
  const all = clocks(t);
  const open = all.filter((c) => c.open);

  if (open.some((c) => c.breached || (!paused && c.dueAt !== null && c.dueAt.getTime() <= at))) return "breached";
  if (
    !paused &&
    open.some((c) => !c.breached && c.warnAt !== null && c.dueAt !== null && c.warnAt.getTime() <= at && c.dueAt.getTime() > at)
  ) {
    return "breaching_soon";
  }
  if (!paused && open.some((c) => c.dueAt !== null)) return "on_track";
  if (!open.some((c) => c.dueAt !== null) && all.some((c) => c.metOnTime)) return "met";
  return null;
}
