"use client";

// One saved view in the sidebar: a link to the inbox showing it, highlighted
// while it's the one on screen. With no ?view= in the URL the inbox shows
// the person's default view, so that one is highlighted then. A view with
// extra filters on top (?view=...&q=...) stays highlighted: it's where the
// list started.

import { Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";

export function ViewLink({ id, name, shared, isDefault, children }: { id: string; name: string; shared: boolean; isDefault: boolean; children?: React.ReactNode }) {
  const pathname = usePathname();
  const view = useSearchParams().get("view");
  const current = pathname === "/tickets" && (view === id || (view === null && isDefault));
  return (
    <Link
      href={`/tickets?view=${id}`}
      aria-current={current ? "page" : undefined}
      className={cn(
        "press group flex h-8 min-w-0 items-center gap-2 rounded-md pr-2 pl-[2.1rem] text-[0.8rem] text-muted-foreground outline-none md:h-7",
        "focus-visible:ring-2 focus-visible:ring-ring",
        "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
        current && "bg-secondary font-medium text-foreground",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {shared && (
        <span title="Shared with everyone" className="shrink-0 text-muted-foreground/70">
          <Users aria-hidden className="size-3" />
          <span className="sr-only">(shared)</span>
        </span>
      )}
      {children}
    </Link>
  );
}
