// Five weeks of made-up helpdesk history, so the Reports page has something
// real-looking to show on a fresh install with sample data.
//
// The setup wizard's demo tickets (tickets-demo.ts) are a handful of recent
// ones for the inbox. Reports need more: tickets spread over weeks, some
// answered by the AI and some by people, a few reopened, a backlog of every
// age, and AI token usage. Everything here is backdated, including the
// ticket_events rows, because reports count events (Rule 6).
//
// It's deterministic (a fixed random seed), so every install and every
// screenshot gets the same story. All people and companies are fictional and
// use .example addresses.

import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { aiActor, systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { aiRuns, fieldDefinitions, messages, tickets, users } from "@/lib/db/schema";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import type { Tx } from "./messages";
import { syncSla } from "./sla-engine";
import { defaultTeamId } from "./teams";

/** Every seeded ticket carries this tag, which is also how a second run knows to do nothing. */
export const DEMO_HISTORY_TAG = "demo-history";

const TICKETS = 72;
const DAYS = 35;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const AGENTS = [
  { email: "sam.rivera@acme-robotics.example", name: "Sam Rivera" },
  { email: "mia.okafor@acme-robotics.example", name: "Mia Okafor" },
];

const REQUESTERS = [
  { email: "lena.kowalski@acme-robotics.example", name: "Lena Kowalski" },
  { email: "omar.haddad@acme-robotics.example", name: "Omar Haddad" },
  { email: "grace.liu@acme-robotics.example", name: "Grace Liu" },
  { email: "diego.santos@northwind-labs.example", name: "Diego Santos" },
  { email: "hana.sato@northwind-labs.example", name: "Hana Sato" },
  { email: "felix.wagner@contoso-tools.example", name: "Felix Wagner" },
  { email: "amara.diallo@contoso-tools.example", name: "Amara Diallo" },
  { email: "noah.berg@acme-robotics.example", name: "Noah Berg" },
];

type Kind = {
  category: string;
  priority: "low" | "normal" | "high" | "urgent";
  /** Chance the AI answers it from the knowledge base on its own. */
  aiChance: number;
  subjects: string[];
  device?: string[];
  app?: string[];
};

// Weighted by how often each kind of ticket shows up.
const KINDS: { weight: number; kind: Kind }[] = [
  {
    weight: 5,
    kind: {
      category: "Access",
      priority: "normal",
      aiChance: 0.75,
      subjects: ["Forgot my password", "Locked out after too many attempts", "How do I set up MFA on a new phone?", "Password expired while travelling"],
      device: ["laptop", "phone"],
    },
  },
  {
    weight: 3,
    kind: {
      category: "Network",
      priority: "high",
      aiChance: 0.45,
      subjects: ["VPN won't connect from home", "Wi-Fi drops in meeting room 2", "VPN asks for a certificate"],
      device: ["laptop"],
      app: ["vpn"],
    },
  },
  {
    weight: 3,
    kind: {
      category: "Email",
      priority: "normal",
      aiChance: 0.35,
      subjects: ["Outlook keeps asking for my password", "Shared mailbox missing in Outlook", "Teams notifications stopped"],
      device: ["laptop", "desktop"],
      app: ["outlook", "teams"],
    },
  },
  {
    weight: 2,
    kind: {
      category: "Hardware",
      priority: "high",
      aiChance: 0,
      subjects: ["Laptop screen flickers", "Docking station not detecting monitors", "Keyboard keys sticking", "Laptop battery drains in an hour"],
      device: ["laptop", "desktop", "tablet"],
    },
  },
  {
    weight: 2,
    kind: {
      category: "Printing",
      priority: "low",
      aiChance: 0.4,
      subjects: ["Add the 3rd floor printer", "Printer says offline", "Scans don't arrive by email"],
      device: ["printer"],
    },
  },
  {
    weight: 1,
    kind: {
      category: "Software",
      priority: "normal",
      aiChance: 0.2,
      subjects: ["Need access to the payroll app", "SharePoint site shows access denied", "Request a design tool licence"],
      app: ["payroll", "sharepoint"],
    },
  },
];

/** A small seeded random number generator (mulberry32), so the history is the same every time. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Creates the history once. A second call (or a call after the tag exists) adds nothing. */
export async function seedDemoHistory(actor: Actor): Promise<{ created: number }> {
  assertCan(actor, "settings.manage");
  const db = getDb();
  const now = Date.now();
  const rand = random(20261205);
  const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)];
  const between = (min: number, max: number) => min + rand() * (max - min);

  return db.transaction(async (tx) => {
    // Serialise concurrent calls, then check whether it already ran.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('unseat:demo-history'))`);
    const [already] = await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(sql`${DEMO_HISTORY_TAG} = any(${tickets.tags})`)
      .limit(1);
    if (already) return { created: 0 };

    // Only fill custom fields that exist (sample data creates them), with valid options.
    const fields = await tx
      .select({ key: fieldDefinitions.key, options: fieldDefinitions.options })
      .from(fieldDefinitions)
      .where(and(eq(fieldDefinitions.entity, "ticket"), isNull(fieldDefinitions.archivedAt), inArray(fieldDefinitions.key, ["device_type", "affected_app"])));
    const valid = (key: string, value: string | undefined) =>
      value !== undefined && fields.find((f) => f.key === key)?.options.some((o) => o.value === value) ? value : undefined;

    // People: two demo agents (no password, so they can't sign in) and requesters.
    for (const person of [...AGENTS.map((a) => ({ ...a, role: "agent" as const })), ...REQUESTERS.map((r) => ({ ...r, role: "requester" as const }))]) {
      await tx.insert(users).values(person).onConflictDoNothing({ target: users.email });
    }
    const people = await tx
      .select({ id: users.id, email: users.email, role: users.role })
      .from(users)
      .where(inArray(users.email, [...AGENTS, ...REQUESTERS].map((p) => p.email)));
    const idOf = (email: string) => people.find((p) => p.email === email)!.id;
    const agentIds = AGENTS.map((a) => idOf(a.email));

    // The default department, where real email lands, so agents in it see these tickets too.
    const teamId = await defaultTeamId(tx);

    const totalWeight = KINDS.reduce((s, k) => s + k.weight, 0);
    const pickKind = () => {
      let r = rand() * totalWeight;
      for (const k of KINDS) if ((r -= k.weight) < 0) return k.kind;
      return KINDS[0].kind;
    };

    for (let i = 0; i < TICKETS; i++) {
      const kind = pickKind();
      const requester = pick(REQUESTERS);
      // Spread over the last five weeks, a little busier recently, never on the hour.
      const ageDays = DAYS * Math.pow(rand(), 1.15);
      const createdAt = new Date(now - ageDays * DAY - between(0, HOUR));
      const at = (hoursAfter: number) => new Date(createdAt.getTime() + hoursAfter * HOUR);
      const custom: Record<string, string> = {};
      const device = valid("device_type", kind.device && pick(kind.device));
      const app = valid("affected_app", kind.app && pick(kind.app));
      if (device) custom.device_type = device;
      if (app) custom.affected_app = app;
      const priority = rand() < 0.12 ? "urgent" : kind.priority;

      // What happened to it.
      const byAi = rand() < kind.aiChance;
      const assignee = byAi ? null : pick(agentIds);
      const firstResponseH = byAi ? between(0.02, 0.08) : between(0.25, rand() < 0.8 ? 6 : 30);
      const resolveH = byAi ? firstResponseH + 0.01 : firstResponseH + between(1, rand() < 0.75 ? 30 : 110);
      // Recent tickets are often still open; a few old ones are stuck in pending.
      const stillOpen = at(resolveH).getTime() > now || (ageDays < 2.5 && rand() < 0.6) || (!byAi && rand() < 0.1);
      const responded = at(firstResponseH).getTime() < now;
      const reopened = !stillOpen && !byAi && rand() < 0.18;
      const reopenH = resolveH + between(2, 20);
      const finalResolveH = reopenH + between(1, 24);
      const finalResolved = reopened && at(finalResolveH).getTime() < now;
      const agentFollowUp = byAi && !stillOpen && rand() < 0.1; // a person replied too: not deflected
      const lastResolveH = reopened ? finalResolveH : resolveH;
      const status = stillOpen || (reopened && !finalResolved) ? (rand() < 0.35 ? "pending" : "open") : "resolved";

      const agentActor = assignee ? userActor({ id: assignee, role: "agent" }) : null;
      const [ticket] = await tx
        .insert(tickets)
        .values({
          subject: kind.subjects[i % kind.subjects.length],
          status,
          priority,
          category: kind.category,
          tags: [DEMO_HISTORY_TAG],
          requesterId: idOf(requester.email),
          assigneeId: assignee,
          teamId,
          channel: "email",
          summary: null,
          aiState: "done",
          custom,
          firstResponseAt: responded ? at(firstResponseH) : null,
          resolvedAt: status === "resolved" ? at(lastResolveH) : null,
          resolvedBy: status === "resolved" ? (byAi ? "ai" : "agent") : null,
          createdAt,
          updatedAt: status === "resolved" ? at(lastResolveH) : createdAt,
        })
        .returning({ id: tickets.id });
      const ticketId = ticket.id;
      const system = systemActor();

      await writeTicketEvent(tx, system, { ticketId, type: "created", meta: { via: "email", seed: "history" }, createdAt });
      await tx.insert(messages).values({
        ticketId,
        channel: "email",
        direction: "in",
        visibility: "public",
        authorType: "requester",
        authorId: idOf(requester.email),
        fromAddress: requester.email,
        bodyText: `Hi IT, ${kind.subjects[i % kind.subjects.length].toLowerCase()}. Can you help?\n\n${requester.name.split(" ")[0]}`,
        createdAt,
      });
      await writeTicketEvent(tx, aiActor(), { ticketId, type: "field_changed", field: "category", oldValue: null, newValue: kind.category, createdAt: at(0.01) });

      // AI usage: triage and summary on every ticket, then an answer or a draft.
      const answerModel = rand() < 0.25 ? "claude-sonnet-5-5" : "claude-haiku-5-5";
      const runs = [
        { step: "triage", model: "claude-haiku-5-5", input: 900, output: 160 },
        { step: "summary", model: "claude-haiku-5-5", input: 700, output: 70 },
        { step: byAi ? "answer" : "draft", model: answerModel, input: 2600, output: 420 },
      ];
      await tx.insert(aiRuns).values(
        runs.map((r, n) => ({
          ticketId,
          step: r.step,
          provider: "anthropic",
          model: r.model,
          inputSummary: "demo history",
          output: null,
          inputTokens: Math.round(r.input * between(0.7, 1.4)),
          outputTokens: Math.round(r.output * between(0.7, 1.4)),
          latencyMs: Math.round(between(400, 2600)),
          status: "ok" as const,
          createdAt: at(0.005 * (n + 1)),
        })),
      );

      if (assignee) {
        await writeTicketEvent(tx, system, { ticketId, type: "assigned", field: "assignee", oldValue: null, newValue: assignee, createdAt: at(0.1) });
      }
      if (responded) {
        const author = byAi ? aiActor() : agentActor!;
        await tx.insert(messages).values({
          ticketId,
          channel: "email",
          direction: "out",
          visibility: "public",
          authorType: byAi ? "ai" : "agent",
          authorId: byAi ? null : assignee,
          fromAddress: "help@acme-robotics.example",
          bodyText: byAi ? "Hi, here is how to sort this out, from our guide. Reply if it doesn't help." : "Thanks, I'm looking into this now.",
          createdAt: at(firstResponseH),
        });
        await writeTicketEvent(tx, author, {
          ticketId,
          type: "message_added",
          meta: { via: byAi ? "ai" : "user", direction: "out", visibility: "public", authorType: byAi ? "ai" : "agent" },
          createdAt: at(firstResponseH),
        });
        await writeTicketEvent(tx, author, { ticketId, type: "status_changed", field: "status", oldValue: "new", newValue: "open", createdAt: at(firstResponseH) });
      }
      if (agentFollowUp) {
        const helper = pick(agentIds);
        await tx.insert(messages).values({
          ticketId,
          channel: "email",
          direction: "out",
          visibility: "public",
          authorType: "agent",
          authorId: helper,
          fromAddress: "help@acme-robotics.example",
          bodyText: "Just checking that this worked for you.",
          createdAt: at(firstResponseH + 0.005),
        });
      }

      const resolveAt = async (hours: number, from: string) => {
        const who = byAi ? aiActor() : agentActor!;
        await writeTicketEvent(tx, who, { ticketId, type: "status_changed", field: "status", oldValue: from, newValue: "resolved", createdAt: at(hours) });
        await writeTicketEvent(tx, who, { ticketId, type: "resolved", meta: { resolvedBy: byAi ? "ai" : "agent" }, createdAt: at(hours) });
      };
      if (!stillOpen) {
        await resolveAt(resolveH, "open");
        if (reopened) {
          await writeTicketEvent(tx, system, { ticketId, type: "reopened", meta: { via: "email" }, createdAt: at(reopenH) });
          await writeTicketEvent(tx, system, { ticketId, type: "status_changed", field: "status", oldValue: "resolved", newValue: "open", createdAt: at(reopenH) });
          if (finalResolved) await resolveAt(finalResolveH, "open");
        }
      }

      // SLA as if it had been running all along: due dates from the policy,
      // then the breach the sweep would have recorded at the due time.
      const lastChange = status === "resolved" ? at(lastResolveH) : new Date(now);
      await syncSla(tx, system, ticketId, { now: lastChange });
      await backfillBreaches(tx, ticketId, reopened ? at(reopenH) : createdAt, now);
    }
    return { created: TICKETS };
  });
}


/**
 * Writes the sla_breached events a sweep running every few minutes would
 * have written, backdated to each due time. Same meta as sla-sweep.ts, so
 * the SLA panel and reports read them like real ones. Demo data only: real
 * breaches come from the sweep, which also sends the escalation emails.
 */
async function backfillBreaches(tx: Tx, ticketId: string, resolutionStart: Date, now: number) {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId));
  const done = t.status === "resolved" || t.status === "closed";
  const clocks = [
    { target: "first_response" as const, dueAt: t.firstResponseDueAt, metAt: t.firstResponseAt, cycle: "first" },
    { target: "resolution" as const, dueAt: t.resolutionDueAt, metAt: done ? t.resolvedAt : null, cycle: resolutionStart.toISOString() },
  ];
  for (const clock of clocks) {
    if (!clock.dueAt) continue;
    const late = clock.metAt ? clock.metAt > clock.dueAt : clock.dueAt.getTime() <= now;
    // A pending ticket's clock is paused, so it can't breach while waiting.
    if (!late || (!clock.metAt && t.status === "pending")) continue;
    await writeTicketEvent(tx, systemActor(), {
      ticketId,
      type: "sla_breached",
      meta: { target: clock.target, cycle: clock.cycle, dueAt: clock.dueAt.toISOString(), policyId: t.slaPolicyId, priority: t.priority, escalation: {}, seed: "history" },
      createdAt: clock.dueAt,
    });
    await tx
      .update(tickets)
      .set(clock.target === "first_response" ? { firstResponseBreached: true } : { resolutionBreached: true })
      .where(eq(tickets.id, ticketId));
  }
}
