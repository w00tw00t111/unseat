// /settings/sla/calendars/new: add a business calendar.

import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarForm } from "@/components/sla/calendar-form";
import { requireAdmin } from "@/lib/auth/session";
import { getSetting } from "@/lib/settings";

export const metadata: Metadata = { title: "New calendar" };

export const instant = false;

export default async function NewCalendarPage() {
  await connection();
  await requireAdmin();
  const org = await getSetting("org");
  // Listed on the server so the browser renders exactly the same options.
  return <CalendarForm calendar={null} timeZones={Intl.supportedValuesOf("timeZone")} defaultTimeZone={org.timezone || "UTC"} />;
}
