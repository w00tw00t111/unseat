"use client";

// The main navigation. Client-side only to know which link is current.

import { BookOpen, ChartColumn, Inbox, MessageSquareText, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/tickets", match: "/tickets", label: "Tickets", Icon: Inbox, adminOnly: false },
  { href: "/kb", match: "/kb", label: "Knowledge base", Icon: BookOpen, adminOnly: false },
  { href: "/canned-responses", match: "/canned-responses", label: "Canned responses", Icon: MessageSquareText, adminOnly: false },
  { href: "/reports", match: "/reports", label: "Reports", Icon: ChartColumn, adminOnly: false },
  // Links straight to the first settings page; any /settings/* page counts as current.
  { href: "/settings/general", match: "/settings", label: "Settings", Icon: Settings, adminOnly: true },
] as const;

export function NavLinks({
  isAdmin,
  className,
  ticketsChildren,
}: {
  isAdmin: boolean;
  className?: string;
  /** Shown under Tickets on wider screens: the saved views list. */
  ticketsChildren?: React.ReactNode;
}) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className={className}>
      <ul className="flex gap-1 md:flex-col">
        {LINKS.filter((link) => isAdmin || !link.adminOnly).map(({ href, match, label, Icon }) => {
          const current = pathname === match || pathname.startsWith(`${match}/`);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "press flex h-11 items-center gap-2.5 rounded-lg px-3 text-sm text-muted-foreground outline-none md:h-8 md:px-2.5",
                  "focus-visible:ring-2 focus-visible:ring-ring",
                  "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                  current && "bg-secondary font-medium text-foreground",
                )}
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                {label}
              </Link>
              {href === "/tickets" && ticketsChildren && <div className="hidden md:block">{ticketsChildren}</div>}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
