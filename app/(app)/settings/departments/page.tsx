// /settings/departments: the department tree (up to three levels), who is in
// each one, and where new tickets land. Called "teams" in the code.

import type { Metadata } from "next";
import { connection } from "next/server";
import { DepartmentsManager } from "@/components/departments/departments-manager";
import { requireAdmin } from "@/lib/auth/session";
import * as teams from "@/lib/services/teams";
import * as users from "@/lib/services/users";

export const metadata: Metadata = { title: "Departments" };
export const instant = false;

export default async function DepartmentsSettingsPage() {
  await connection();
  const { actor } = await requireAdmin();
  const [all, members, staff] = await Promise.all([
    teams.listTeams(actor, { includeArchived: true }),
    teams.membersByTeam(actor),
    users.listAssignable(actor),
  ]);

  return <DepartmentsManager departments={all} members={members} staff={staff} />;
}
