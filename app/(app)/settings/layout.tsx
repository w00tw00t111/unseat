// Settings are for admins only. Agents who follow an old link go back to the inbox.

import { connection } from "next/server";
import { SettingsNav } from "@/components/shell/settings-nav";
import { requireAdmin } from "@/lib/auth/session";

export const instant = false;

export default async function SettingsLayout({ children }: LayoutProps<"/settings">) {
  await connection();
  await requireAdmin();

  return (
    <div className="flex flex-1 flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row lg:gap-10 lg:py-8">
      <div className="shrink-0 lg:w-44">
        <h1 className="mb-3 text-xl">Settings</h1>
        <SettingsNav />
      </div>
      <div className="min-w-0 max-w-3xl flex-1">{children}</div>
    </div>
  );
}
