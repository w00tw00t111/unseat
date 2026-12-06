// The shared look of a suggestion banner: the AI badge, the message, the
// buttons, and a status line for errors. One card style for every kind.
//
// It enters once with the app's `.enter` motion (rise 8px and fade, strong
// ease-out; a plain fade under reduced motion, see app/globals.css): the
// banner arrives after the header has rendered, and the motion says "this
// is new" without making the page jump.

import { cn } from "@/lib/utils";
import { AiBadge } from "../chips";

export const BANNER_BUTTON =
  "press inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[0.8rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-8";
export const PRIMARY_BUTTON = cn(BANNER_BUTTON, "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/90");
export const QUIET_BUTTON = cn(BANNER_BUTTON, "text-link [@media(hover:hover)_and_(pointer:fine)]:hover:bg-link/10");

export function BannerFrame({
  label,
  more,
  error,
  children,
  actions,
}: {
  /** What the banner is about, for screen readers ("Possible duplicate"). */
  label: string;
  /** How many other suggestions wait behind this one. */
  more: number;
  error: string | null;
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <section aria-label={label} className="enter mt-4 rounded-xl border border-link/25 bg-link/5 px-4 py-3 dark:border-link/30 dark:bg-link/10">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <AiBadge className="mt-0.5" label="Suggestion" />
          <div className="min-w-0 flex-1 text-[0.86rem] leading-relaxed">{children}</div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-1 sm:shrink-0 sm:justify-end">{actions}</div>}
      </div>
      {(error || more > 0) && (
        <p role="status" aria-live="polite" className={cn("mt-2 text-[0.78rem]", error ? "text-destructive" : "text-muted-foreground")}>
          {error ?? `${more} more suggestion${more === 1 ? "" : "s"} after this one.`}
        </p>
      )}
    </section>
  );
}
