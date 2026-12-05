"use server";

// Server action behind the /setup form. It only translates the form into a
// service call: the rules live in lib/services/setup.ts.

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/auth";
import { Conflict, ValidationFailed } from "@/lib/errors";
import * as setup from "@/lib/services/setup";

export type SetupFormState = {
  error: string | null;
  issues: Record<string, string>;
  /**
   * What was typed (never the password). React resets a form after its
   * action runs, so the form shows these again instead of empty fields.
   */
  values: Record<string, string>;
};

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

export async function completeSetupAction(_prev: SetupFormState, form: FormData): Promise<SetupFormState> {
  const adminEmail = text(form, "adminEmail");
  const adminPassword = text(form, "adminPassword");
  const values = Object.fromEntries(
    ["orgName", "supportAddress", "timezone", "adminName", "adminEmail"].map((name) => [name, text(form, name)]),
  );
  try {
    await setup.completeSetup({
      orgName: text(form, "orgName"),
      supportAddress: text(form, "supportAddress"),
      timezone: text(form, "timezone") || "UTC",
      adminName: text(form, "adminName"),
      adminEmail,
      adminPassword,
      demoData: form.get("demoData") === "on",
      setupToken: text(form, "setupToken") || undefined,
    });
  } catch (err) {
    if (err instanceof ValidationFailed) return { error: "Check the highlighted fields.", issues: err.issues, values };
    if (err instanceof Conflict) redirect("/login");
    console.error("setup failed", err);
    return { error: "Setup couldn't finish. Check the database status above, then try again.", issues: {}, values };
  }

  // Sign the new admin in right away. Called on the server, so Better Auth's
  // nextCookies plugin sets the session cookie on this response.
  try {
    const auth = await getAuth();
    await auth.api.signInEmail({ body: { email: adminEmail, password: adminPassword }, headers: await headers() });
  } catch (err) {
    // The admin exists; they can sign in by hand.
    console.error("setup: automatic sign-in failed", err);
    redirect("/login");
  }
  redirect("/setup/next");
}
