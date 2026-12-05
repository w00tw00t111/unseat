// Helpers shared by every service.
//
// Services are shaped `fn(actor, input)`. Input is validated with an exported
// zod schema; the result is a plain, JSON-serializable object. The same zod
// schemas will generate the v1.5 OpenAPI spec and MCP tool schemas.

import { z } from "zod";
import { AppError, ValidationFailed } from "@/lib/errors";

/** Cursor pagination, used by every list (UI included). */
export const PageInput = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(25),
});
export type PageInput = z.infer<typeof PageInput>;

export type Page<T> = { items: T[]; nextCursor: string | null };

/** Parse input with a zod schema, throwing our typed ValidationFailed error. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issues: Record<string, string> = {};
  for (const issue of result.error.issues) {
    issues[issue.path.join(".") || "_"] = issue.message;
  }
  throw new ValidationFailed(issues);
}

/** Placeholder for service functions built in later steps. */
export class NotImplemented extends AppError {
  constructor(what: string) {
    super("NotImplemented", 501, `${what} is not built yet`);
  }
}
