// SLA policies: which targets apply to a ticket.
//
// Policies are checked in order (position); the first enabled one whose
// conditions match the ticket wins. Conditions use the workflow format
// (lib/workflows/conditions.ts), so any built-in or custom field works. The
// default policy matches everything and is always checked last, so every
// ticket gets targets.

import { z } from "zod";
import { TICKET_PRIORITIES } from "@/lib/db/schema/enums";
import { ConditionsSchema, evaluateConditions, fieldsUsed, type Conditions, type TicketFacts } from "@/lib/workflows/conditions";

export type Priority = (typeof TICKET_PRIORITIES)[number];

// Up to a year of business minutes, which is far more than anyone needs.
const Minutes = z.number().int().min(1).max(525_600).nullable();

/** Per-priority targets in business minutes. `null` = no target for that clock. */
export const TargetSchema = z.object({
  firstResponseMinutes: Minutes,
  resolutionMinutes: Minutes,
});
export type Target = z.infer<typeof TargetSchema>;

export const TargetsSchema = z.object({
  low: TargetSchema,
  normal: TargetSchema,
  high: TargetSchema,
  urgent: TargetSchema,
});
export type Targets = z.infer<typeof TargetsSchema>;

const HOUR = 60;

/**
 * The seed defaults from the spec, in business minutes. "1 day" means one
 * working day of the policy's calendar: 540 minutes for the default Mon-Fri
 * 08:00-17:00, so a 1-day target from 09:00 ends at 09:00 the next working
 * day. The editor converts days the same way (see workingDayMinutes).
 */
export function defaultTargets(dayMinutes: number = 9 * HOUR): Targets {
  return {
    urgent: { firstResponseMinutes: 1 * HOUR, resolutionMinutes: 4 * HOUR },
    high: { firstResponseMinutes: 4 * HOUR, resolutionMinutes: 1 * dayMinutes },
    normal: { firstResponseMinutes: 1 * dayMinutes, resolutionMinutes: 3 * dayMinutes },
    low: { firstResponseMinutes: 1 * dayMinutes, resolutionMinutes: 5 * dayMinutes },
  };
}

/** Defaults for the seeded Mon-Fri 08:00-17:00 calendar. */
export const DEFAULT_TARGETS: Targets = defaultTargets();

/** What happens when a target is at risk (75 percent) or missed. */
export const EscalationsSchema = z.object({
  /** Email the assignee (or every admin if unassigned) at 75 percent. */
  notifyOnWarning: z.boolean().default(true),
  /** Email the assignee and every admin when a target is missed. */
  notifyOnBreach: z.boolean().default(true),
  /** Raise priority one step on breach (normal -> high), never past urgent. */
  raisePriorityOnBreach: z.boolean().default(false),
  /** Reassign to this agent on breach. */
  reassignToOnBreach: z.uuid().nullable().default(null),
});
export type Escalations = z.infer<typeof EscalationsSchema>;

export const DEFAULT_ESCALATIONS: Escalations = EscalationsSchema.parse({});

/** A policy as the matcher and the SLA math need it. */
export type SlaPolicyRule = {
  id: string;
  name: string;
  position: number;
  enabled: boolean;
  isDefault: boolean;
  conditions: Conditions;
  targets: Targets;
  calendarId: string | null;
  escalations: Escalations;
};

/** Reads a policy row leniently: a broken JSON column falls back to safe values. */
export function parsePolicy(row: {
  id: string;
  name: string;
  position: number;
  enabled: boolean;
  isDefault: boolean;
  conditions: unknown;
  targets: unknown;
  calendarId: string | null;
  escalations: unknown;
}): SlaPolicyRule {
  const conditions = ConditionsSchema.safeParse(row.conditions);
  const targets = TargetsSchema.safeParse(row.targets);
  const escalations = EscalationsSchema.safeParse(row.escalations ?? {});
  return {
    id: row.id,
    name: row.name,
    position: row.position,
    // Broken conditions on a custom policy must never match by accident, so
    // the policy is treated as switched off until an admin fixes it.
    enabled: row.isDefault || (row.enabled && conditions.success),
    isDefault: row.isDefault,
    conditions: conditions.success ? conditions.data : { all: [] },
    targets: targets.success ? targets.data : DEFAULT_TARGETS,
    calendarId: row.calendarId,
    escalations: escalations.success ? escalations.data : DEFAULT_ESCALATIONS,
  };
}

/** Policies in the order they're checked: by position, the default always last. */
export function orderPolicies<T extends Pick<SlaPolicyRule, "position" | "isDefault" | "name">>(policies: T[]): T[] {
  return [...policies].sort(
    (a, b) => Number(a.isDefault) - Number(b.isDefault) || a.position - b.position || a.name.localeCompare(b.name),
  );
}

/**
 * The policy that applies to a ticket: the first enabled one (in order) whose
 * conditions match, else the default. Null only if no default exists, which
 * the SLA service prevents by creating one.
 */
export function matchPolicy(policies: SlaPolicyRule[], facts: TicketFacts): SlaPolicyRule | null {
  for (const policy of orderPolicies(policies)) {
    if (policy.isDefault) return policy;
    if (policy.enabled && evaluateConditions(policy.conditions, facts)) return policy;
  }
  return null;
}

/** The fields any policy looks at, so the service knows which changes can switch policy. */
export function policyFields(policies: SlaPolicyRule[]): Set<string> {
  const fields = new Set<string>(["priority"]);
  for (const p of policies) if (p.enabled && !p.isDefault) for (const f of fieldsUsed(p.conditions)) fields.add(f);
  return fields;
}

/** One priority step up, for "raise priority on breach". */
export function raisedPriority(priority: Priority): Priority {
  const i = TICKET_PRIORITIES.indexOf(priority);
  return TICKET_PRIORITIES[Math.min(i + 1, TICKET_PRIORITIES.length - 1)];
}
