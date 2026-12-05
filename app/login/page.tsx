// /login: sign in with a password or a magic link.
//
// New installs have no admin yet, so they're sent to /setup. Someone already
// signed in goes straight to the inbox.

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { canSendAuthEmail } from "@/lib/auth/auth-email";
import { safeNextPath } from "@/lib/auth/next-path";
import { getViewer } from "@/lib/auth/session";
import * as system from "@/lib/services/system";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

// Reads the session and install state on every request.
export const instant = false;

// Better Auth sends people back here with ?error=... when a link fails.
const LINK_ERRORS: Record<string, string> = {
  EXPIRED_TOKEN: "That sign-in link has expired. Ask for a new one below.",
  INVALID_TOKEN: "That sign-in link has already been used or isn't valid. Ask for a new one below.",
  new_user_signup_disabled: "There's no helpdesk account for that email. Ask an admin to invite you.",
  failed_to_create_session: "This account can't sign in to the helpdesk. Ask an admin for access.",
};

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  await connection();
  const status = await system.getStatus();
  if (status.database === "ready" && !status.adminExists) redirect("/setup");
  const { error, next } = await searchParams;
  // Where they were going before the proxy sent them here (only paths on this site).
  const nextPath = safeNextPath(next);
  if (status.database === "ready" && (await getViewer())) redirect(nextPath);

  const errorCode = typeof error === "string" ? error : null;
  const linkError = errorCode ? (LINK_ERRORS[errorCode] ?? "That sign-in link didn't work. Ask for a new one below.") : null;

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex h-14 items-center justify-between px-4 sm:px-6">
        <span className="text-[0.95rem] font-semibold tracking-tight">Unseat</span>
        <ThemeSwitcher />
      </header>

      <main className="flex flex-1 items-start justify-center px-4 pt-[12vh] pb-16 sm:px-6">
        <div className="enter w-full max-w-sm">
          <h1 className="text-2xl">Sign in to your helpdesk</h1>
          <p className="mt-2 text-[0.9rem] leading-relaxed text-muted-foreground">
            For agents and admins. Customers don&apos;t need an account: they just email support.
          </p>
          <LoginForm magicLinkAvailable={canSendAuthEmail()} initialError={linkError} nextPath={nextPath} />
        </div>
      </main>
    </div>
  );
}
