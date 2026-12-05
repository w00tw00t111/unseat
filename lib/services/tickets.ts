// Ticket service: the only code that reads or changes tickets.
//
// Step 1 defines the contract (input schemas and signatures). The Inbox
// workstream implements the bodies in Steps 3 to 5. Every write must call
// writeTicketEvent (Rule 6) and check permissions with assertCan.

import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { CHANNELS, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import { NotImplemented, PageInput, type Page } from "./shared";

/** What a ticket looks like outside the service (plain, serializable). */
export type TicketDto = {
  number: number;
  subject: string;
  status: (typeof TICKET_STATUSES)[number];
  priority: (typeof TICKET_PRIORITIES)[number];
  category: string | null;
  tags: string[];
  requester: { id: string; name: string; email: string };
  assignee: { id: string; name: string } | null;
  summary: string | null;
  custom: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export const ListTicketsInput = PageInput.extend({
  status: z.array(z.enum(TICKET_STATUSES)).optional(),
  priority: z.array(z.enum(TICKET_PRIORITIES)).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  tag: z.string().optional(),
  search: z.string().max(200).optional(),
  // Rule 7: any custom field is filterable, by key.
  custom: z.record(z.string(), z.unknown()).optional(),
});

export const GetTicketInput = z.object({ number: z.number().int().positive() });

export const CreateTicketInput = z.object({
  subject: z.string().min(1).max(500),
  bodyText: z.string().default(""),
  requesterEmail: z.string().email(),
  requesterName: z.string().optional(),
  channel: z.enum(CHANNELS).default("email"),
  priority: z.enum(TICKET_PRIORITIES).optional(),
});

export const UpdateTicketInput = z.object({
  number: z.number().int().positive(),
  status: z.enum(TICKET_STATUSES).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  category: z.string().nullable().optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  tags: z.array(z.string().min(1).max(50)).optional(),
  // Validated against active field definitions by lib/fields.
  custom: z.record(z.string(), z.unknown()).optional(),
});

export const ReplyInput = z.object({
  number: z.number().int().positive(),
  bodyText: z.string().min(1),
});

export const AddNoteInput = ReplyInput;

export async function list(actor: Actor, input: z.input<typeof ListTicketsInput>): Promise<Page<TicketDto>> {
  void actor;
  void input;
  throw new NotImplemented("tickets.list");
}

export async function get(actor: Actor, input: z.input<typeof GetTicketInput>): Promise<TicketDto> {
  void actor;
  void input;
  throw new NotImplemented("tickets.get");
}

export async function create(actor: Actor, input: z.input<typeof CreateTicketInput>): Promise<TicketDto> {
  void actor;
  void input;
  throw new NotImplemented("tickets.create");
}

export async function update(actor: Actor, input: z.input<typeof UpdateTicketInput>): Promise<TicketDto> {
  void actor;
  void input;
  throw new NotImplemented("tickets.update");
}

/** Public reply to the requester (sent by email). */
export async function reply(actor: Actor, input: z.input<typeof ReplyInput>): Promise<{ messageId: string }> {
  void actor;
  void input;
  throw new NotImplemented("tickets.reply");
}

/** Internal note, visible to agents only. */
export async function addNote(actor: Actor, input: z.input<typeof AddNoteInput>): Promise<{ messageId: string }> {
  void actor;
  void input;
  throw new NotImplemented("tickets.addNote");
}
