// A plain browser-style frame around a product screenshot, so it reads as the
// app itself rather than a loose picture.

export function AppWindow({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={`overflow-hidden rounded-xl border bg-card shadow-[0_24px_60px_-28px_rgb(11_12_14/0.35)] dark:shadow-[0_24px_60px_-28px_rgb(0_0_0/0.9)] ${className}`}
    >
      <div className="flex h-9 items-center gap-1.5 border-b px-3.5" aria-hidden="true">
        <span className="size-2.5 rounded-full bg-foreground/15" />
        <span className="size-2.5 rounded-full bg-foreground/15" />
        <span className="size-2.5 rounded-full bg-foreground/15" />
      </div>
      {children}
    </div>
  );
}
