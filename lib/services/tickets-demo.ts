// Demo tickets for a fresh install, so the inbox isn't empty on first look.
//
// All people and companies are fictional and use .example domains (reserved
// for documentation, so no real mailbox can receive mail at them). The setup
// wizard calls seedDemoTickets after seedDemoFields, so custom values are set
// when the demo fields exist and skipped otherwise.

import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { aiActor, type Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { fieldDefinitions, messages, ticketEvents, tickets, users } from "@/lib/db/schema";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { syncSla } from "./sla-engine";
import { defaultTeamId } from "./teams";

type DemoTicket = {
  from: { email: string; name: string };
  subject: string;
  body: string;
  status: "new" | "open" | "pending" | "resolved";
  priority: "low" | "normal" | "high" | "urgent";
  category?: string;
  tags?: string[];
  custom?: Record<string, unknown>;
  /** Resolved by the AI with a KB-grounded answer (fills the "AI-resolved" view). */
  aiAnswer?: string;
  hoursAgo: number;
};

const DEMO: DemoTicket[] = [
  {
    from: { email: "maya.chen@acme-robotics.example", name: "Maya Chen" },
    subject: "Laptop won't turn on after coffee spill",
    body: "I knocked my coffee over the keyboard this morning. The laptop shut off and now nothing happens when I press the power button. I have a customer demo at 3pm.",
    status: "new",
    priority: "urgent",
    category: "Hardware",
    custom: { device_type: "laptop" },
    hoursAgo: 1,
  },
  {
    from: { email: "tom.reyes@acme-robotics.example", name: "Tom Reyes" },
    subject: "VPN drops every few minutes from home",
    body: "Since Monday the VPN disconnects about every five minutes when I work from home. At the office it's fine. I've restarted my router.",
    status: "open",
    priority: "high",
    category: "Network",
    tags: ["remote"],
    custom: { affected_app: "vpn", device_type: "laptop" },
    hoursAgo: 5,
  },
  {
    from: { email: "priya.nair@northwind-labs.example", name: "Priya Nair" },
    subject: "Outlook keeps asking for my password",
    body: "Outlook pops up a password prompt every hour or so, even though I type the right password. Teams works fine.",
    status: "open",
    priority: "normal",
    category: "Email",
    custom: { affected_app: "outlook" },
    hoursAgo: 26,
  },
  {
    from: { email: "sam.okafor@northwind-labs.example", name: "Sam Okafor" },
    subject: "New starter next Monday needs a laptop and accounts",
    body: "Jordan Lee joins the lab team on Monday. Please set up a laptop, an email account and access to the shared lab drive.",
    status: "pending",
    priority: "normal",
    category: "Access",
    tags: ["onboarding"],
    hoursAgo: 50,
  },
  {
    from: { email: "lena.kowalski@acme-robotics.example", name: "Lena Kowalski" },
    subject: "Printer on floor 2 jams on every job",
    body: "The big printer by the kitchen on floor 2 jams on every print job. There's a paper jam light even after clearing it.",
    status: "new",
    priority: "low",
    category: "Hardware",
    custom: { device_type: "printer" },
    hoursAgo: 3,
  },
  {
    from: { email: "omar.haddad@acme-robotics.example", name: "Omar Haddad" },
    subject: "How do I reset my password?",
    body: "I forgot my password over the holidays. How do I reset it?",
    status: "resolved",
    priority: "normal",
    category: "Access",
    aiAnswer:
      "You can reset it yourself: go to the sign-in page, choose \"Forgot password\", and follow the link we email you. The link works for 30 minutes. See the knowledge base article \"Reset your password\" for screenshots.",
    hoursAgo: 30,
  },
  {
    from: { email: "grace.liu@northwind-labs.example", name: "Grace Liu" },
    subject: "Moving my authenticator to a new phone",
    body: "I got a new phone. How do I move my MFA authenticator app over without getting locked out?",
    status: "resolved",
    priority: "normal",
    category: "Access",
    custom: { device_type: "phone" },
    aiAnswer:
      "Before you wipe the old phone, sign in to your account security page, add the new phone as a second authenticator, approve one test sign-in on it, then remove the old phone. The article \"Set up multi-factor authentication (MFA)\" walks through each step.",
    hoursAgo: 72,
  },
  {
    from: { email: "diego.alvarez@acme-robotics.example", name: "Diego Alvarez" },
    subject: "Teams calls freeze when I share my screen",
    body: "Whenever I share my screen in a Teams call, the call freezes for everyone after about a minute. Audio-only calls are fine.",
    status: "open",
    priority: "high",
    category: "Software",
    custom: { affected_app: "teams", device_type: "desktop" },
    hoursAgo: 8,
  },
];

/** Creates the demo tickets once. Calling it again does nothing. */
export async function seedDemoTickets(actor: Actor): Promise<{ created: number }> {
  assertCan(actor, "ticket.create");
  const db = getDb();

  return db.transaction(async (tx) => {
    // Idempotent: demo tickets are marked with meta.seed on their "created" event.
    const [already] = await tx
      .select({ id: ticketEvents.id })
      .from(ticketEvents)
      .where(and(eq(ticketEvents.type, "created"), sql`${ticketEvents.meta}->>'seed' = 'true'`))
      .limit(1);
    if (already) return { created: 0 };

    // Only set custom values for demo fields that exist (and their options).
    const fields = await tx
      .select({ key: fieldDefinitions.key, options: fieldDefinitions.options })
      .from(fieldDefinitions)
      .where(and(eq(fieldDefinitions.entity, "ticket"), isNull(fieldDefinitions.archivedAt), inArray(fieldDefinitions.key, ["device_type", "affected_app"])));
    const validCustom = (custom: Record<string, unknown> = {}) =>
      Object.fromEntries(
        Object.entries(custom).filter(([key, value]) => fields.find((f) => f.key === key)?.options.some((o) => o.value === value)),
      );

    // Demo tickets land where real email would: the default team.
    const teamId = await defaultTeamId(tx);
    for (const demo of DEMO) {
      const createdAt = new Date(Date.now() - demo.hoursAgo * 3_600_000);
      await tx.insert(users).values({ email: demo.from.email, name: demo.from.name, role: "requester" }).onConflictDoNothing({ target: users.email });
      const [requester] = await tx.select({ id: users.id }).from(users).where(eq(users.email, demo.from.email));

      const resolved = demo.status === "resolved";
      const [ticket] = await tx
        .insert(tickets)
        .values({
          subject: demo.subject,
          requesterId: requester.id,
          teamId,
          status: demo.status,
          priority: demo.priority,
          category: demo.category ?? null,
          tags: demo.tags ?? [],
          custom: validCustom(demo.custom),
          resolvedBy: resolved && demo.aiAnswer ? "ai" : null,
          resolvedAt: resolved ? new Date(createdAt.getTime() + 60_000) : null,
          firstResponseAt: demo.aiAnswer ? new Date(createdAt.getTime() + 60_000) : null,
          createdAt,
          updatedAt: createdAt,
        })
        .returning({ id: tickets.id });

      const meta = { via: "email", seed: true };
      await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "created", meta, createdAt });
      const [inbound] = await tx
        .insert(messages)
        .values({
          ticketId: ticket.id,
          direction: "in",
          visibility: "public",
          authorType: "requester",
          authorId: requester.id,
          fromAddress: demo.from.email,
          bodyText: demo.body,
          createdAt,
          updatedAt: createdAt,
        })
        .returning({ id: messages.id });
      await writeTicketEvent(tx, actor, {
        ticketId: ticket.id,
        type: "message_added",
        meta: { ...meta, messageId: inbound.id, direction: "in", visibility: "public", authorType: "requester" },
        createdAt,
      });
      // Later steps happen a minute apart, so the timeline reads in order.
      const later = new Date(createdAt.getTime() + 60_000);

      if (demo.aiAnswer) {
        const answeredAt = later;
        const [answer] = await tx
          .insert(messages)
          .values({
            ticketId: ticket.id,
            direction: "out",
            visibility: "public",
            authorType: "ai",
            bodyText: demo.aiAnswer,
            createdAt: answeredAt,
            updatedAt: answeredAt,
          })
          .returning({ id: messages.id });
        // The AI wrote this answer, so its event is the AI's too.
        await writeTicketEvent(tx, aiActor(), {
          ticketId: ticket.id,
          type: "message_added",
          meta: { ...meta, messageId: answer.id, direction: "out", visibility: "public", authorType: "ai" },
          createdAt: answeredAt,
        });
      }
      if (demo.status !== "new") {
        await writeTicketEvent(tx, demo.aiAnswer ? aiActor() : actor, {
          ticketId: ticket.id,
          type: "status_changed",
          field: "status",
          oldValue: "new",
          newValue: demo.status,
          meta,
          createdAt: later,
        });
      }
      if (resolved) {
        await writeTicketEvent(tx, demo.aiAnswer ? aiActor() : actor, {
          ticketId: ticket.id,
          type: "resolved",
          meta: { ...meta, resolvedBy: demo.aiAnswer ? "ai" : "agent" },
          createdAt: later,
        });
      }
      // SLA as if it had been applied when the ticket arrived.
      await syncSla(tx, actor, ticket.id, { now: later });
    }
    return { created: DEMO.length };
  });
}
