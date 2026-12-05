"use server";

// Server actions for the knowledge base pages. They only turn form data into
// a service call; the rules live in lib/services/kb.ts (Rule 14).

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as kb from "@/lib/services/kb";

export type ArticleFormState = {
  error: string | null;
  issues: Record<string, string>;
  /** ISO time of the last successful save, for the "Saved" note. */
  savedAt: string | null;
};

export async function saveArticleAction(_prev: ArticleFormState, form: FormData): Promise<ArticleFormState> {
  const { actor } = await requireStaff();
  const id = String(form.get("id") ?? "") || undefined;

  let saved: kb.KbArticleDto;
  try {
    saved = await kb.save(actor, {
      id,
      title: String(form.get("title") ?? ""),
      bodyMd: String(form.get("bodyMd") ?? ""),
      published: form.get("published") === "on",
    });
  } catch (err) {
    if (err instanceof ValidationFailed) return { error: null, issues: err.issues, savedAt: null };
    if (err instanceof AppError) return { error: err.message, issues: {}, savedAt: null };
    throw err;
  }

  revalidatePath("/kb");
  // A new article gets its own address, so a refresh doesn't create it twice.
  if (!id) redirect(`/kb/${saved.id}?created=1`);
  return { error: null, issues: {}, savedAt: saved.updatedAt };
}
