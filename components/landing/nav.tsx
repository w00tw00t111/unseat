// The top bar: name on the left, page sections in the middle, sign-in and the
// main action on the right. It is fixed to the top and floats over the
// page, so every section starts on a whole screen.

import { ButtonLink, LINKS, VercelMark } from "./links";
import { WRAP } from "./section-head";

const SECTIONS = [
  { href: "#how", label: "How it works" },
  { href: "#features", label: "Features" },
  { href: "#runbooks", label: "Runbooks" },
  { href: "#deploy", label: "Deploy" },
];

export function LandingNav() {
  return (
    <header className="nav landing fixed inset-x-0 top-0 z-40 border-b border-transparent bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/70">
      {/* The first stop for keyboard users: jump past the bar to the page. */}
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-primary focus:px-4 focus:py-2.5 focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <nav aria-label="Main" className={`${WRAP} grid h-16 grid-cols-[1fr_auto] items-center gap-4 md:grid-cols-[1fr_auto_1fr]`}>
        <a href="#top" className="inline-flex min-h-11 items-center gap-2 text-[1.0625rem] font-semibold tracking-tight">
          <svg viewBox="0 0 20 20" aria-hidden="true" className="size-5">
            <rect width="20" height="20" rx="5" className="fill-primary" />
            <path d="M6 5.5v5a4 4 0 0 0 8 0v-5" fill="none" strokeWidth="2" strokeLinecap="round" className="stroke-primary-foreground" />
          </svg>
          Unseat
        </a>
        <ul className="hidden items-center gap-1 md:flex">
          {SECTIONS.map((s) => (
            <li key={s.href}>
              <a
                href={s.href}
                className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-3.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
              >
                {s.label}
              </a>
            </li>
          ))}
          <li>
            <a
              href={LINKS.repo}
              target="_blank"
              rel="noopener"
              className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-3.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              GitHub
            </a>
          </li>
        </ul>
        <div className="flex items-center justify-end gap-1.5">
          <a
            href={LINKS.signIn}
            className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition-colors hover:bg-accent"
          >
            Sign in
          </a>
          {/* On a phone the hero's own button is on screen, so the bar skips it. */}
          <div className="hidden lg:block">
            <ButtonLink href={LINKS.deploy} className="px-4 text-sm">
              <VercelMark />
              Deploy to Vercel
            </ButtonLink>
          </div>
        </div>
      </nav>
    </header>
  );
}
