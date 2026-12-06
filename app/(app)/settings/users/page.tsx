// /settings/users: who can sign in, and inviting new teammates.

import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { canSendAuthEmail } from "@/lib/auth/auth-email";
import { requireAdmin } from "@/lib/auth/session";
import * as teams from "@/lib/services/teams";
import * as users from "@/lib/services/users";
import { InviteForm } from "./invite-form";
import { RoleSelect } from "./role-select";

export const metadata: Metadata = { title: "Users" };
export const instant = false;

export default async function UsersSettingsPage({ searchParams }: PageProps<"/settings/users">) {
  await connection();
  const { actor, user: me } = await requireAdmin();
  const { cursor } = await searchParams;
  const [page, departments] = await Promise.all([
    users.list(actor, { limit: 50, cursor: typeof cursor === "string" ? cursor : undefined }),
    teams.listTeams(actor),
  ]);

  return (
    <div className="grid gap-10">
      <section aria-labelledby="team-heading" className="enter">
        <h2 id="team-heading" className="text-lg">
          Team
        </h2>
        <p className="mt-1 mb-5 text-[0.88rem] text-muted-foreground">
          Admins and agents can sign in. People who email support don&apos;t need an account.
        </p>
        <ul className="divide-y rounded-xl border bg-card">
          {page.items.map((u) => (
            <li key={u.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {u.name}
                  {u.id === me.id && <span className="ml-1.5 font-normal text-muted-foreground">(you)</span>}
                </p>
                <p className="truncate text-[0.8rem] text-muted-foreground">{u.email}</p>
              </div>
              <RoleSelect userId={u.id} role={u.role} name={u.name} />
            </li>
          ))}
        </ul>
        {page.nextCursor && (
          <Link
            href={`/settings/users?cursor=${page.nextCursor}`}
            className="mt-3 inline-flex h-11 items-center text-sm font-medium text-link underline-offset-4 hover:underline sm:h-8"
          >
            Show more people
          </Link>
        )}
      </section>

      <section aria-labelledby="invite-heading">
        <h2 id="invite-heading" className="text-lg">
          Invite a teammate
        </h2>
        <p className="mt-1 mb-5 text-[0.88rem] text-muted-foreground">
          {canSendAuthEmail()
            ? "They get an email with a sign-in link, then set a password from their account page."
            : "Email isn't set up yet, so give them a temporary password and tell them yourself."}
        </p>
        <InviteForm emailAvailable={canSendAuthEmail()} departments={departments.map((d) => ({ id: d.id, label: d.label, depth: d.depth, isDefault: d.isDefault }))} />
      </section>
    </div>
  );
}
