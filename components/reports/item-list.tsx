// A list of saved reports or dashboards: name, a one-line summary, who made
// it and when it last changed. Each row is a link to the item.

import { ChevronRight, Users } from "lucide-react";
import Link from "next/link";

export type ItemRow = { id: string; href: string; name: string; summary: string; meta: string; shared: boolean };

export function ItemList({ label, items, empty, more }: { label: string; items: ItemRow[]; empty: React.ReactNode; more?: string | null }) {
  return (
    <section aria-label={label}>
      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed px-4 py-6 text-[0.85rem] text-muted-foreground">{empty}</div>
      ) : (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card">
          {items.map((item) => (
            <li key={item.id}>
              <Link
                href={item.href}
                className="group flex min-h-14 items-center gap-3 px-4 py-2.5 outline-none focus-visible:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/60"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[0.9rem] font-medium">{item.name}</span>
                    {item.shared && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-secondary px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">
                        <Users aria-hidden className="size-3" />
                        Shared
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-[0.78rem] text-muted-foreground">{item.summary}</span>
                </span>
                <span className="hidden shrink-0 text-right text-[0.75rem] text-muted-foreground sm:block">{item.meta}</span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {more && (
        <Link href={more} className="press mt-2 inline-flex h-11 items-center rounded-lg px-2 text-[0.82rem] text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground">
          Show more
        </Link>
      )}
    </section>
  );
}

/** "Ava Agent · 3 days ago" */
export function itemMeta(by: string, updatedAt: string, now = Date.now()): string {
  const days = Math.floor((now - new Date(updatedAt).getTime()) / 86_400_000);
  const when = days <= 0 ? "today" : days === 1 ? "yesterday" : days < 30 ? `${days} days ago` : new Date(updatedAt).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
  return `${by} · ${when}`;
}
