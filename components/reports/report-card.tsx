// A titled card for one report, with its "Export CSV" link in the corner.

import { Download } from "lucide-react";
import { cn } from "@/lib/utils";

export function ReportCard({
  title,
  description,
  exportHref,
  exportLabel,
  actions,
  children,
  className,
  id,
}: {
  title: string;
  description?: string;
  /** Where "Export CSV" downloads this report, with the current filters. */
  exportHref?: string;
  /** Accessible name, e.g. "Export volume as CSV". */
  exportLabel?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  id?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cn("min-w-0 rounded-xl border bg-card", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-4 pt-3.5 sm:px-5">
        <div className="min-w-0">
          <h2 id={headingId} className="text-[0.95rem] font-semibold tracking-tight">
            {title}
          </h2>
          {description && <p className="mt-0.5 text-[0.78rem] text-muted-foreground">{description}</p>}
        </div>
        <div className="flex items-center gap-1.5">
          {actions}
          {exportHref && <ExportLink href={exportHref} label={exportLabel ?? `Export ${title.toLowerCase()} as CSV`} />}
        </div>
      </div>
      <div className="px-4 pt-3 pb-4 sm:px-5">{children}</div>
    </section>
  );
}

export function ExportLink({ href, label }: { href: string; label: string }) {
  return (
    // A plain link: the browser downloads the file (Content-Disposition), no JavaScript needed.
    <a
      href={href}
      aria-label={label}
      className={cn(
        "press inline-flex h-11 items-center gap-1.5 rounded-lg border bg-background px-2.5 text-[0.8rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8",
        "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary",
      )}
    >
      <Download aria-hidden className="size-3.5" />
      Export CSV
    </a>
  );
}
