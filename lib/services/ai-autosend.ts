// Facts the AI pipeline checks before it may auto-send an answer, beyond the
// admin's settings and KB grounding (lib/ai/guard.ts).
//
// Spec 6.2: a ticket made by splitting or cloning already has an agent
// involved, so the AI drafts on it and never answers the requester by itself.

import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { tickets } from "@/lib/db/schema";

/** How the ticket came to exist (tickets.created_via), or null if it's gone. */
export async function ticketOrigin(ticketId: string): Promise<string | null> {
  const [row] = await getDb().select({ createdVia: tickets.createdVia }).from(tickets).where(eq(tickets.id, ticketId));
  return row?.createdVia ?? null;
}
