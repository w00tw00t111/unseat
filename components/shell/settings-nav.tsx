"use client";

// Sections of /settings. Pages that aren't built yet still get a link, so the
// list doesn't jump around as the app grows.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const SECTIONS = [
  { href: "/settings/general", label: "General" },
  { href: "/settings/users", label: "Users" },
  { href: "/settings/departments", label: "Departments" },
  { href: "/settings/fields", label: "Fields" },
  { href: "/settings/workflows", label: "Workflows" },
  { href: "/settings/sla", label: "SLAs" },
  { href: "/settings/runbooks", label: "Runbooks" },
  { href: "/settings/ai", label: "AI" },
  { href: "/settings/reporting", label: "Reporting" },
  { href: "/settings/status", label: "Status" },
];

export function SettingsNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings">
      <ul className="flex gap-1 overflow-x-auto lg:flex-col">
        {SECTIONS.map(({ href, label }) => {
          const current = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={href} className="shrink-0">
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "press flex h-11 items-center rounded-lg px-3 text-sm text-muted-foreground outline-none lg:h-8 lg:px-2.5",
                  "focus-visible:ring-2 focus-visible:ring-ring",
                  "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                  current && "bg-secondary font-medium text-foreground",
                )}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
