// Row locks on a ticket, taken the same way everywhere so two transactions
// working on one ticket queue up instead of deadlocking.
//
// Why "FOR NO KEY UPDATE" and not "FOR UPDATE": inserting any row that points
// at a ticket (a message, an event, a workflow run) makes Postgres take a
// light "key share" lock on the ticket row, to keep it from being deleted.
// FOR UPDATE conflicts with that lock; FOR NO KEY UPDATE does not. With FOR
// UPDATE, an email reply and a workflow on the same ticket could each insert
// a child row and then wait for the other's FOR UPDATE: a deadlock (40P01).
// FOR NO KEY UPDATE is what a plain UPDATE takes anyway, and it still makes
// two writers of the same ticket wait their turn.
//
// Rule of thumb: a transaction that changes a ticket locks it FIRST, before
// inserting anything for it.

import "server-only";
import { eq } from "drizzle-orm";
import { tickets } from "@/lib/db/schema";
import type { Tx } from "./messages";

/** Lock one ticket row for this transaction. Returns false when it doesn't exist. */
export async function lockTicketForUpdate(tx: Tx, where: { id: string } | { number: number }): Promise<boolean> {
  const [row] = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where("id" in where ? eq(tickets.id, where.id) : eq(tickets.number, where.number))
    .for("no key update");
  return Boolean(row);
}
