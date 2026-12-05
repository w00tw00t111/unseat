// /account: your own profile, password and theme. Someone invited by magic
// link lands here first (?welcome=1) to set a password, so password sign-in
// keeps working even when email is down.

import type { Metadata } from "next";
import { connection } from "next/server";
import { FormMessage } from "@/components/shell/form-controls";
import { SignOutButton } from "@/components/shell/sign-out-button";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { requireStaff } from "@/lib/auth/session";
import * as users from "@/lib/services/users";
import { PasswordForm } from "./password-form";

export const metadata: Metadata = { title: "Your account" };
export const instant = false;

export default async function AccountPage({ searchParams }: PageProps<"/account">) {
  await connection();
  const { actor } = await requireStaff();
  const profile = await users.me(actor);
  const { welcome } = await searchParams;

  return (
    <div className="enter grid max-w-xl gap-8 px-4 py-6 sm:px-6 lg:py-8">
      <div>
        <h1 className="text-xl">Your account</h1>
        <p className="mt-1 text-[0.88rem] text-muted-foreground">
          {profile.name} · {profile.email} · <span className="capitalize">{profile.role}</span>
        </p>
      </div>

      {welcome && !profile.hasPassword && (
        <FormMessage tone="success">Welcome aboard. Set a password so you can sign in without an email link.</FormMessage>
      )}

      <section aria-labelledby="password-heading">
        <h2 id="password-heading" className="mb-3 text-base">
          {profile.hasPassword ? "Change password" : "Set a password"}
        </h2>
        <PasswordForm hasPassword={profile.hasPassword} email={profile.email} />
      </section>

      <section aria-labelledby="appearance-heading" className="flex items-center justify-between gap-4">
        <div>
          <h2 id="appearance-heading" className="text-base">
            Appearance
          </h2>
          <p className="text-[0.82rem] text-muted-foreground">Follow your system, or pick light or dark.</p>
        </div>
        <ThemeSwitcher />
      </section>

      <section aria-labelledby="signout-heading" className="flex items-center justify-between gap-4 md:hidden">
        <h2 id="signout-heading" className="text-base">
          Sign out
        </h2>
        <SignOutButton />
      </section>
    </div>
  );
}
