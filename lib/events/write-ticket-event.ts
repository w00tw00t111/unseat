// Rule 6: every ticket change writes a ticket_events row.
//
// Services call this inside the same transaction as the change itself, so a
// change and its history are saved together or not at all.

import type { Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { ticketEvents } from "@/lib/db/schema";
import type { TICKET_EVENT_TYPES } from "@/lib/db/schema/enums";

export type TicketEventType = (typeof TICKET_EVENT_TYPES)[number];

/** A database handle or an open transaction (both have .insert). */
type DbOrTx = Pick<Db, "insert">;

export type TicketEventInput = {
  ticketId: string;
  type: TicketEventType;
  field?: string;
  oldValue?: unknown;
  newValue?: unknown;
  meta?: Record<string, unknown>;
};

export async function writeTicketEvent(db: DbOrTx, actor: Actor, event: TicketEventInput): Promise<void> {
  await db.insert(ticketEvents).values({
    ticketId: event.ticketId,
    type: event.type,
    actorType: actor.type,
    actorId: actor.id,
    field: event.field ?? null,
    oldValue: event.oldValue ?? null,
    newValue: event.newValue ?? null,
    meta: event.meta ?? {},
  });
}
