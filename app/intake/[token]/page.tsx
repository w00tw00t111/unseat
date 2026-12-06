// /intake/ui_<token>: the HR intake form. HR (or an MSP's client) asks for an
// onboarding or offboarding here without signing in. The secret link is the
// key, and the page shows nothing from the help desk but its name
// (lib/services/runbook-intake.ts).
//
// Outside the signed-in area on purpose, and without the app's navigation.

import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { CLIENT_IP_HEADER_NAME } from "@/lib/auth/client-ip";
import { openIntakeLink } from "@/lib/services/runbook-intake";
import { IntakeForm } from "./intake-form";

// The URL holds a secret: keep it out of search engines and other sites' logs.
export const metadata: Metadata = { title: "HR request", robots: { index: false, follow: false }, referrer: "no-referrer" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

function Shell({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex h-14 items-center justify-between px-4 sm:px-6">
        <span className="text-[0.95rem] font-semibold tracking-tight">{name}</span>
        <ThemeSwitcher />
      </header>
      <main className="flex flex-1 justify-center px-4 pt-[6vh] pb-20 sm:px-6">{children}</main>
    </div>
  );
}

function Message({ title, detail }: { title: string; detail: string }) {
  return (
    <Shell name="HR request">
      <div className="enter w-full max-w-md pt-[6vh]">
        <h1 className="text-2xl">{title}</h1>
        <p className="mt-2 text-[0.9rem] leading-relaxed text-muted-foreground">{detail}</p>
      </div>
    </Shell>
  );
}

export default async function IntakePage({ params }: PageProps<"/intake/[token]">) {
  await connection();
  const { token } = await params;
  const opened = await openIntakeLink(token, (await headers()).get(CLIENT_IP_HEADER_NAME) || null);
  if (opened.status === "rate_limited") {
    return <Message title="Too many requests" detail="Wait a minute, then reload the page." />;
  }
  if (opened.status === "not_found") {
    return (
      <Message
        title="This link doesn't work"
        detail="It may have been revoked or mistyped. Ask your IT contact for the current HR request link."
      />
    );
  }
  return (
    <Shell name={opened.form.helpdeskName}>
      <IntakeForm token={token} helpdeskName={opened.form.helpdeskName} kinds={opened.form.kinds} />
    </Shell>
  );
}
