// /settings/sla/calendars/[id]: edit one business calendar.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { CalendarForm } from "@/components/sla/calendar-form";
import { requireAdmin } from "@/lib/auth/session";
import * as sla from "@/lib/services/sla";

export const metadata: Metadata = { title: "Calendar" };

export const instant = false;

export default async function CalendarPage({ params }: PageProps<"/settings/sla/calendars/[id]">) {
  await connection();
  const { actor } = await requireAdmin();
  const { id } = await params;
  const calendar = (await sla.getSettings(actor)).calendars.find((c) => c.id === id);
  if (!calendar) notFound();
  // Listed on the server so the browser renders exactly the same options.
  return <CalendarForm calendar={calendar} timeZones={Intl.supportedValuesOf("timeZone")} defaultTimeZone={calendar.timezone} />;
}
