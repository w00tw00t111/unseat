// User service: agents, admins and requesters. Contract only in Step 1;
// the Platform workstream builds it in Step 2.

import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { USER_ROLES } from "@/lib/db/schema/enums";
import { NotImplemented, PageInput, type Page } from "./shared";

export type UserDto = {
  id: string;
  name: string;
  email: string;
  role: (typeof USER_ROLES)[number];
};

export const ListUsersInput = PageInput.extend({
  role: z.enum(USER_ROLES).optional(),
});

// Sign-up is invite-only: admins invite agents and admins.
export const InviteUserInput = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(200),
  role: z.enum(["admin", "agent"]),
});

export async function list(actor: Actor, input: z.input<typeof ListUsersInput>): Promise<Page<UserDto>> {
  void actor;
  void input;
  throw new NotImplemented("users.list");
}

export async function invite(actor: Actor, input: z.input<typeof InviteUserInput>): Promise<UserDto> {
  void actor;
  void input;
  throw new NotImplemented("users.invite");
}
