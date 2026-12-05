"use client";

// One business calendar: time zone, opening hours per weekday (or 24/7) and
// holidays. SLA clocks only run inside these hours. Saving recomputes the
// due dates of open tickets that use it.

import { Plus, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveCalendarAction } from "@/app/(app)/settings/sla/actions";
import { Field, FormMessage, Input, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { CalendarDto } from "@/lib/services/sla";
import { ALWAYS_OPEN_HOURS, OFFICE_HOURS, WEEKDAYS_MONDAY_FIRST, type Holiday, type Weekday, type WeeklyHours } from "@/lib/sla/calendar";
import { cn } from "@/lib/utils";
import { DAY_LONG, DAY_SHORT } from "./hours-summary";

type Draft = { name: string; timezone: string; weeklyHours: WeeklyHours; holidays: Holiday[]; alwaysOpen: boolean };

const ICON_BUTTON =
  "press grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:size-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";

export function CalendarForm({ calendar, timeZones, defaultTimeZone }: { calendar: CalendarDto | null; timeZones: string[]; defaultTimeZone: string }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(
    calendar
      ? { name: calendar.name, timezone: calendar.timezone, weeklyHours: calendar.weeklyHours, holidays: calendar.holidays, alwaysOpen: calendar.alwaysOpen }
      : { name: "", timezone: defaultTimeZone, weeklyHours: OFFICE_HOURS, holidays: [], alwaysOpen: false },
  );
  // What the days looked like before 24/7 was switched on, to bring back if it's switched off.
  const [officeHours, setOfficeHours] = useState<WeeklyHours>(calendar && !calendar.alwaysOpen ? calendar.weeklyHours : OFFICE_HOURS);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, start] = useTransition();

  const setDay = (day: Weekday, open: boolean, start = "08:00", end = "17:00") =>
    setDraft((d) => ({ ...d, weeklyHours: { ...d.weeklyHours, [day]: open ? [{ start, end }] : [] } }));

  const setAlwaysOpen = (on: boolean) => {
    if (on) setOfficeHours(draft.weeklyHours);
    setDraft((d) => ({ ...d, alwaysOpen: on, weeklyHours: on ? ALWAYS_OPEN_HOURS : officeHours }));
  };

  const save = () =>
    start(async () => {
      const result = await saveCalendarAction({
        id: calendar?.id,
        name: draft.name,
        timezone: draft.timezone,
        weeklyHours: draft.weeklyHours,
        holidays: draft.holidays.filter((h) => h.date),
      });
      setIssues(result.ok ? {} : result.issues);
      setMessage({ ok: result.ok, text: result.message });
      if (result.ok && !calendar && result.data) router.replace(`/settings/sla/calendars/${result.data.id}`);
    });

  const zones = timeZones.includes(draft.timezone) ? timeZones : [draft.timezone, ...timeZones];
  const dayIssue = (day: Weekday) => Object.entries(issues).find(([k]) => k.startsWith(`weeklyHours.${day}`))?.[1];

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      noValidate
      className="grid gap-5"
    >
      <div>
        <Link href="/settings/sla" className="text-[0.82rem] text-muted-foreground underline-offset-4 hover:underline">
          SLAs
        </Link>
        <h2 className="mt-0.5 text-lg">{calendar ? calendar.name : "New calendar"}</h2>
      </div>

      {message && <FormMessage tone={message.ok ? "success" : "error"}>{message.text}</FormMessage>}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="calendar-name" error={issues.name}>
          <Input
            id="calendar-name"
            value={draft.name}
            maxLength={80}
            placeholder="Business hours"
            aria-invalid={!!issues.name || undefined}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
          />
        </Field>
        <Field label="Time zone" htmlFor="calendar-timezone" error={issues.timezone}>
          <Select id="calendar-timezone" value={draft.timezone} onChange={(e) => setDraft((d) => ({ ...d, timezone: e.target.value }))}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z.replaceAll("_", " ")}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <section aria-labelledby="calendar-hours" className="rounded-xl border bg-card p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h3 id="calendar-hours" className="text-sm">Opening hours</h3>
          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm sm:min-h-0">
            <Switch checked={draft.alwaysOpen} onCheckedChange={setAlwaysOpen} aria-label="Open 24/7" />
            Open 24/7
          </label>
        </div>
        {draft.alwaysOpen ? (
          <p className="text-[0.85rem] text-muted-foreground">The clock runs around the clock, every day. Holidays below still don&apos;t count.</p>
        ) : (
          <ul className="grid gap-1" aria-label="Opening hours per day">
            {WEEKDAYS_MONDAY_FIRST.map((day) => {
              const range = draft.weeklyHours[day][0];
              const open = !!range;
              const error = dayIssue(day);
              return (
                <li key={day} className="grid grid-cols-[4.5rem_auto_1fr] items-center gap-x-3 gap-y-1 py-1 sm:grid-cols-[6.5rem_auto_1fr]">
                  <span className="text-sm">
                    <span className="sm:hidden">{DAY_SHORT[day]}</span>
                    <span className="hidden sm:inline">{DAY_LONG[day]}</span>
                  </span>
                  <label className="grid size-11 cursor-pointer place-items-center sm:size-auto">
                    <Switch checked={open} onCheckedChange={(on) => setDay(day, on)} aria-label={`Open on ${DAY_LONG[day]}`} />
                  </label>
                  {open ? (
                    <span className="flex items-center gap-1.5">
                      <Input
                        type="time"
                        aria-label={`${DAY_LONG[day]} opens`}
                        value={range.start}
                        onChange={(e) => setDay(day, true, e.target.value, range.end)}
                        aria-invalid={!!error || undefined}
                        className="w-[7.5rem] tabular-nums"
                      />
                      <span className="text-muted-foreground" aria-hidden>
                        –
                      </span>
                      <Input
                        type="time"
                        aria-label={`${DAY_LONG[day]} closes`}
                        value={range.end === "24:00" ? "23:59" : range.end}
                        onChange={(e) => setDay(day, true, range.start, e.target.value)}
                        aria-invalid={!!error || undefined}
                        className="w-[7.5rem] tabular-nums"
                      />
                    </span>
                  ) : (
                    <span className="text-[0.85rem] text-muted-foreground">Closed</span>
                  )}
                  {error && <p className="col-span-3 text-[0.75rem] text-destructive">{error}</p>}
                </li>
              );
            })}
          </ul>
        )}
        {issues.weeklyHours && <p className="mt-2 text-[0.78rem] text-destructive">{issues.weeklyHours}</p>}
      </section>

      <section aria-labelledby="calendar-holidays" className="rounded-xl border bg-card p-3 sm:p-4">
        <h3 id="calendar-holidays" className="text-sm">Holidays</h3>
        <p className="mt-1 mb-3 text-[0.82rem] text-muted-foreground">Closed all day. Add each year&apos;s dates; they don&apos;t repeat on their own.</p>
        {draft.holidays.length > 0 && (
          <ul className="mb-2 grid gap-1.5" aria-label="Holidays">
            {draft.holidays.map((holiday, index) => {
              const error = issues[`holidays.${index}.date`] ?? issues[`holidays.${index}.name`];
              return (
                <li key={index} className="grid gap-1">
                  <span className="flex items-center gap-1.5">
                    <Input
                      type="date"
                      aria-label={`Holiday ${index + 1} date`}
                      value={holiday.date}
                      aria-invalid={!!error || undefined}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, holidays: d.holidays.map((h, i) => (i === index ? { ...h, date: e.target.value } : h)) }))
                      }
                      className="w-[10.5rem] tabular-nums"
                    />
                    <Input
                      aria-label={`Holiday ${index + 1} name`}
                      value={holiday.name ?? ""}
                      maxLength={80}
                      placeholder="New Year's Day"
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, holidays: d.holidays.map((h, i) => (i === index ? { ...h, name: e.target.value } : h)) }))
                      }
                      className="min-w-0 flex-1"
                    />
                    <button
                      type="button"
                      className={ICON_BUTTON}
                      aria-label={`Remove holiday ${holiday.name || holiday.date || index + 1}`}
                      onClick={() => setDraft((d) => ({ ...d, holidays: d.holidays.filter((_, i) => i !== index) }))}
                    >
                      <X aria-hidden className="size-4" />
                    </button>
                  </span>
                  {error && <p className="text-[0.75rem] text-destructive">{error}</p>}
                </li>
              );
            })}
          </ul>
        )}
        <Button
          type="button"
          variant="outline"
          className={cn("press h-11 sm:h-8")}
          onClick={() => setDraft((d) => ({ ...d, holidays: [...d.holidays, { date: "", name: "" }] }))}
        >
          <Plus aria-hidden className="size-4" />
          Add holiday
        </Button>
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button type="submit" className="press h-11 sm:h-9" disabled={saving}>
          {saving ? "Saving…" : calendar ? "Save calendar" : "Create calendar"}
        </Button>
      </div>
    </form>
  );
}
