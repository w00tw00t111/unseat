// The signed-in shell: navigation on the left (top on phones), the page on
// the right. Every agent and admin page renders inside it.
//
// Only staff get in. Signed-out visitors and requesters are sent to /login;
// can() in lib/auth/can.ts still checks every action, this is just the door.

import { CircleUser, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { NavLinks } from "@/components/shell/nav-links";
import { SignOutButton } from "@/components/shell/sign-out-button";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { SidebarViews } from "@/components/views/sidebar-views";
import { requireStaff } from "@/lib/auth/session";
import * as system from "@/lib/services/system";

// Reads the session on every request (docs/decisions.md D30).
export const instant = false;

export default async function AppLayout({ children }: LayoutProps<"/">) {
  await connection();
  const { user } = await requireStaff();
  const status = await system.getStatus();
  const isAdmin = user.role === "admin";

  return (
    <div className="flex min-h-full flex-1 flex-col md:flex-row">
      {/* The column carries the background and border and stretches to the
          page's full height; the nav inside stays pinned while the page scrolls. */}
      <div className="shrink-0 border-b bg-card md:w-56 md:border-r md:border-b-0">
        <aside className="flex flex-col md:sticky md:top-0 md:h-dvh">
          <div className="flex h-14 items-center justify-between gap-2 px-4 md:px-3">
            <Link
              href="/tickets"
              className="rounded-md text-[0.95rem] font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Unseat
            </Link>
            <div className="flex items-center gap-1 md:hidden">
              <Link
                href="/account"
                aria-label="Your account"
                className="press grid size-11 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <CircleUser aria-hidden className="size-4" />
              </Link>
              <SignOutButton />
            </div>
          </div>

          <NavLinks
            isAdmin={isAdmin}
            className="overflow-x-auto px-2 pb-2 md:flex-1 md:pb-0"
            ticketsChildren={
              <Suspense fallback={null}>
                <SidebarViews />
              </Suspense>
            }
          />

          <div className="hidden border-t p-3 md:block">
            <div className="flex items-center gap-2">
              <Link
                href="/account"
                className="press min-w-0 flex-1 rounded-lg px-1.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
              >
                <span className="block truncate text-[0.82rem] font-medium">{user.name}</span>
                <span className="block truncate text-[0.72rem] capitalize text-muted-foreground">{user.role}</span>
              </Link>
              <SignOutButton />
            </div>
            <ThemeSwitcher className="mt-2.5" />
          </div>
        </aside>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {isAdmin && !status.appSecret && (
          <div role="status" className="flex items-start gap-2.5 border-b bg-warning-soft px-4 py-2.5 text-[0.82rem] text-warning sm:px-6">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <p className="leading-snug">
              <span className="font-medium">Set APP_SECRET.</span> Stored keys are protected by a generated secret kept
              in the database. Add APP_SECRET as an environment variable and redeploy. Saved keys are re-encrypted
              automatically, and everyone signs in again once.{" "}
              <Link href="/settings/status" className="font-medium underline underline-offset-2">
                See status
              </Link>
            </p>
          </div>
        )}
        <main className="flex min-w-0 flex-1 flex-col">{children}</main>
      </div>
    </div>
  );
}
