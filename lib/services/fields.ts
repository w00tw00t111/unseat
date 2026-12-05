// Custom field service. Contract only in Step 1; built in Step 5.

import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { FIELD_ENTITIES, FIELD_TYPES } from "@/lib/db/schema/enums";
import { NotImplemented } from "./shared";

export type FieldDefinitionDto = {
  id: string;
  entity: (typeof FIELD_ENTITIES)[number];
  key: string;
  label: string;
  description: string | null;
  type: (typeof FIELD_TYPES)[number];
  options: { value: string; label: string }[];
  requiredForAgents: boolean;
  requiredToResolve: boolean;
  visibleToRequester: boolean;
  editableByRequester: boolean;
  aiFillable: boolean;
  position: number;
  archived: boolean;
};

export const ListFieldsInput = z.object({
  entity: z.enum(FIELD_ENTITIES).default("ticket"),
  includeArchived: z.boolean().default(false),
});

export const SaveFieldInput = z.object({
  id: z.string().uuid().optional(),
  entity: z.enum(FIELD_ENTITIES).default("ticket"),
  label: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  type: z.enum(FIELD_TYPES),
  options: z.array(z.object({ value: z.string().min(1), label: z.string().min(1) })).default([]),
  requiredForAgents: z.boolean().default(false),
  requiredToResolve: z.boolean().default(false),
  visibleToRequester: z.boolean().default(false),
  editableByRequester: z.boolean().default(false),
  aiFillable: z.boolean().default(false),
});

export const ArchiveFieldInput = z.object({ id: z.string().uuid() });

export async function list(actor: Actor, input: z.input<typeof ListFieldsInput>): Promise<FieldDefinitionDto[]> {
  void actor;
  void input;
  throw new NotImplemented("fields.list");
}

export async function save(actor: Actor, input: z.input<typeof SaveFieldInput>): Promise<FieldDefinitionDto> {
  void actor;
  void input;
  throw new NotImplemented("fields.save");
}

export async function archive(actor: Actor, input: z.input<typeof ArchiveFieldInput>): Promise<void> {
  void actor;
  void input;
  throw new NotImplemented("fields.archive");
}
