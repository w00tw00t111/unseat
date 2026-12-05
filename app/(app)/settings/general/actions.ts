"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { ValidationFailed } from "@/lib/errors";
import * as settings from "@/lib/services/settings";

export type GeneralFormState = {
  saved: boolean;
  error: string | null;
  issues: Record<string, string>;
  /** What was typed, shown again after an error (React resets the form after an action). */
  values: Record<string, string> | null;
};

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

export async function saveGeneralAction(_prev: GeneralFormState, form: FormData): Promise<GeneralFormState> {
  // Re-check who's asking: a server action is a public endpoint.
  const { actor } = await requireAdmin();
  const values = Object.fromEntries(
    ["orgName", "supportAddress", "timezone", "helpdeskName"].map((name) => [name, text(form, name)]),
  );
  try {
    await settings.updateGeneral(actor, {
      orgName: text(form, "orgName"),
      supportAddress: text(form, "supportAddress"),
      timezone: text(form, "timezone"),
      helpdeskName: text(form, "helpdeskName"),
    });
  } catch (err) {
    if (err instanceof ValidationFailed) return { saved: false, error: null, issues: err.issues, values };
    console.error("settings: save general failed", err);
    return { saved: false, error: "Couldn't save. Try again in a moment.", issues: {}, values };
  }
  revalidatePath("/", "layout");
  return { saved: true, error: null, issues: {}, values: null };
}
