// Turns the signed-in session into an Actor, the only thing services accept.
//
// Pages, layouts and server actions call these helpers; services never see a
// cookie or a request. The role is read fresh from the database on every
// request, so demoting someone takes effect immediately.

import "server-only";
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { userActor, type Actor, type Role } from "./actor";
import { getAuth, isStaffRole } from "./auth";

/** The signed-in person, as much as the UI needs. */
export type CurrentUser = { id: string; name: string; email: string; role: Role };

export type Viewer = { user: CurrentUser; actor: Actor };

/** The signed-in staff member, or null (signed out, or not staff). */
export async function getViewer(): Promise<Viewer | null> {
  const auth = await getAuth();
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;

  const rows = await getDb()
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(eq(users.id, session.user.id))
    .limit(1);
  const user = rows[0];
  // A requester (or someone demoted to requester) never gets an actor.
  if (!user || !isStaffRole(user.role)) return null;
  return { user, actor: userActor(user) };
}

/** The current actor, or null when nobody (or a non-staff user) is signed in. */
export async function getCurrentActor(): Promise<Actor | null> {
  return (await getViewer())?.actor ?? null;
}

/** For signed-in pages and actions: an agent or admin, or off to /login. */
export async function requireStaff(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  return viewer;
}

/** For admin-only pages and actions. Agents are sent back to the inbox. */
export async function requireAdmin(): Promise<Viewer> {
  const viewer = await requireStaff();
  if (viewer.user.role !== "admin") redirect("/tickets");
  return viewer;
}
