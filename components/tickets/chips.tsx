// Small labels used across the inbox and ticket page: status, priority and
// the "AI" badge. Colours come from the theme tokens in app/globals.css, so
// they work in light and dark mode without extra rules.

import { Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

export const STATUS_LABEL = { new: "New", open: "Open", pending: "Pending", resolved: "Resolved", closed: "Closed" } as const;
export const PRIORITY_LABEL = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" } as const;

const STATUS_STYLE: Record<keyof typeof STATUS_LABEL, string> = {
  new: "bg-primary/10 text-link dark:bg-link/15",
  open: "bg-secondary text-foreground",
  pending: "bg-warning-soft text-warning",
  resolved: "bg-success-soft text-success",
  closed: "bg-muted text-muted-foreground",
};

const PRIORITY_STYLE: Record<keyof typeof PRIORITY_LABEL, string> = {
  urgent: "bg-destructive/10 text-destructive dark:bg-destructive/15",
  high: "bg-warning-soft text-warning",
  normal: "text-muted-foreground",
  low: "text-muted-foreground",
};

const CHIP = "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[0.75rem] font-medium leading-none whitespace-nowrap";

export function StatusChip({ status, className }: { status: keyof typeof STATUS_LABEL; className?: string }) {
  return <span className={cn(CHIP, STATUS_STYLE[status], className)}>{STATUS_LABEL[status]}</span>;
}

export function PriorityChip({ priority, className }: { priority: keyof typeof PRIORITY_LABEL; className?: string }) {
  return (
    <span className={cn(CHIP, PRIORITY_STYLE[priority], priority === "normal" || priority === "low" ? "border" : "", className)}>
      {PRIORITY_LABEL[priority]}
    </span>
  );
}

/** A plain chip for category, tags and custom field values. */
export function Chip({ children, className, title }: { children: React.ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cn(CHIP, "border bg-card font-normal text-foreground", className)}>
      {children}
    </span>
  );
}

/**
 * Marks anything the AI wrote or did. Subtle on purpose: it should be easy to
 * spot in a screenshot without shouting over the content.
 */
export function AiBadge({ className, label = "AI" }: { className?: string; label?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded-md border border-link/30 bg-link/10 px-1.5 text-[0.7rem] font-semibold tracking-wide text-link",
        className,
      )}
    >
      <Sparkles aria-hidden className="size-3" />
      {label}
    </span>
  );
}
