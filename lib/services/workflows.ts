// Workflow service. Contract only in Step 1; built on Day 2 (Step 10).
// The rule shape (conditions, actions) is defined in lib/workflows.

import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { WORKFLOW_TRIGGERS } from "@/lib/db/schema/enums";
import { NotImplemented } from "./shared";

export const SaveWorkflowInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(200),
  enabled: z.boolean().default(true),
  trigger: z.enum(WORKFLOW_TRIGGERS),
  conditions: z.unknown(),
  actions: z.unknown(),
  stopProcessing: z.boolean().default(false),
});

export async function list(actor: Actor): Promise<unknown[]> {
  void actor;
  throw new NotImplemented("workflows.list");
}

export async function save(actor: Actor, input: z.input<typeof SaveWorkflowInput>): Promise<unknown> {
  void actor;
  void input;
  throw new NotImplemented("workflows.save");
}
