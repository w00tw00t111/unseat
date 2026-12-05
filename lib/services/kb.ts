// Knowledge base service. Contract only in Step 1; the AI & KB workstream
// builds it in Step 6.

import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { NotImplemented, PageInput, type Page } from "./shared";

export type KbArticleDto = {
  id: string;
  title: string;
  bodyMd: string;
  published: boolean;
  updatedAt: string;
};

export const SearchKbInput = PageInput.extend({
  query: z.string().min(1).max(500),
  publishedOnly: z.boolean().default(true),
});

export const GetKbInput = z.object({ id: z.string().uuid() });

export const SaveKbInput = z.object({
  id: z.string().uuid().optional(),
  title: z.string().min(1).max(300),
  bodyMd: z.string(),
  published: z.boolean().default(false),
});

export async function search(actor: Actor, input: z.input<typeof SearchKbInput>): Promise<Page<KbArticleDto>> {
  void actor;
  void input;
  throw new NotImplemented("kb.search");
}

export async function get(actor: Actor, input: z.input<typeof GetKbInput>): Promise<KbArticleDto> {
  void actor;
  void input;
  throw new NotImplemented("kb.get");
}

export async function save(actor: Actor, input: z.input<typeof SaveKbInput>): Promise<KbArticleDto> {
  void actor;
  void input;
  throw new NotImplemented("kb.save");
}
