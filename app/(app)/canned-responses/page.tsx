// /canned-responses: every canned response you can use, in one list. Anyone
// keeps their own personal ones here; admins also manage the shared ones
// (everyone, or one department) and see what agents suggested for sharing.
// Inserting happens on the ticket page, in the reply box.

import type { Metadata } from "next";
import { connection } from "next/server";
import { CannedManager } from "@/components/canned/canned-manager";
import { requireStaff } from "@/lib/auth/session";
import * as canned from "@/lib/services/canned-responses";
import * as teams from "@/lib/services/teams";

export const metadata: Metadata = { title: "Canned responses" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function CannedResponsesPage() {
  await connection();
  const { actor, user } = await requireStaff();
  const isAdmin = user.role === "admin";
  const [responses, departments] = await Promise.all([
    canned.listForSettings(actor, { includeArchived: true }),
    isAdmin ? teams.listTeams(actor) : Promise.resolve([]),
  ]);

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
      <CannedManager initial={responses} isAdmin={isAdmin} departments={departments.map((d) => ({ id: d.id, label: d.label }))} />
    </div>
  );
}
