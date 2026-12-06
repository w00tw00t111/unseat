"use client";

// Saved views on a phone, where the sidebar is a top bar: one button naming
// the view on screen, opening the list with counts. The inbox mounts it
// (sm:hidden) and loads its props with loadViewsMenu (./views-menu-data.ts).

import { Check, ChevronDown, Settings2, Users } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export type ViewsMenuItem = { id: string; name: string; shared: boolean; count: string | null };

export function ViewsMenu({ views, activeId, className }: { views: ViewsMenuItem[]; activeId: string | null; className?: string }) {
  const active = views.find((v) => v.id === activeId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outline" className={cn("press h-11 max-w-full justify-between gap-2 sm:h-9", className)} />}>
        <span className="truncate">{active?.name ?? "Views"}</span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72 max-w-[calc(100vw-2rem)]">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Saved views</DropdownMenuLabel>
          {views.map((v) => (
            <DropdownMenuItem key={v.id} render={<Link href={`/tickets?view=${v.id}`} />} className="h-11 gap-2">
              <Check aria-hidden className={cn("size-4", v.id === activeId ? "opacity-100" : "opacity-0")} />
              <span className="min-w-0 flex-1 truncate">{v.name}</span>
              {v.shared && (
                <span title="Shared with everyone" className="text-muted-foreground">
                  <Users aria-hidden className="size-3.5" />
                  <span className="sr-only">(shared)</span>
                </span>
              )}
              {v.count !== null && <span className="text-[0.8rem] text-muted-foreground tabular-nums">{v.count}</span>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link href="/tickets/views" />} className="h-11 gap-2 text-muted-foreground">
          <Settings2 aria-hidden className="size-4" />
          Manage views
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
