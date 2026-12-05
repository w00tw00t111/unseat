"use client";

// The tabs across the top of /reports: the overview, the report builder and
// saved reports, dashboards and the live board. Admins also see the
// wallboard links they manage.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

type Section = { href: string; label: string; match: (path: string) => boolean };

const SECTIONS: Section[] = [
  { href: "/reports", label: "Overview", match: (p) => p === "/reports" },
  { href: "/reports/saved", label: "Saved reports", match: (p) => p.startsWith("/reports/saved") || p === "/reports/new" },
  { href: "/reports/dashboards", label: "Dashboards", match: (p) => p.startsWith("/reports/dashboards") },
  { href: "/reports/live", label: "Live", match: (p) => p.startsWith("/reports/live") },
];
const ADMIN_SECTIONS: Section[] = [{ href: "/reports/wallboards", label: "Wallboards", match: (p) => p.startsWith("/reports/wallboards") }];

// The pages built so far (Live and Wallboards arrive with the live board).
const BUILT = ["/reports", "/reports/saved", "/reports/dashboards"];

export function ReportsNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  const all = [...SECTIONS, ...(isAdmin ? ADMIN_SECTIONS : [])].filter((s) => BUILT.includes(s.href));
  return (
    <nav aria-label="Reports">
      <ul className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {all.map((s) => {
          const current = s.match(pathname);
          return (
            <li key={s.href} className="shrink-0">
              <Link
                href={s.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "press flex h-11 items-center rounded-lg px-3 text-sm text-muted-foreground outline-none sm:h-8 sm:px-2.5",
                  "focus-visible:ring-2 focus-visible:ring-ring",
                  "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                  current && "bg-secondary font-medium text-foreground",
                )}
              >
                {s.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
