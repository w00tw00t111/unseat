// The last screen: the closing line with the main action, the name set as
// wide as the page, and the footer links. One <footer> holds all of it, so
// the close and the links always share the final screen.

import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { ButtonLink, LINKS, VercelMark } from "./links";
import { FILL, WRAP } from "./section-head";

const FOOTER_LINKS = [
  { href: LINKS.repo, label: "GitHub" },
  { href: LINKS.readme, label: "README" },
  { href: LINKS.justCommitIt, label: "justcommitit.com" },
  { href: LINKS.signIn, label: "Sign in" },
];

export function LandingFooter() {
  return (
    <footer aria-labelledby="close-title" className="closing landing flex min-h-svh flex-col justify-end overflow-hidden">
      <div className={`${WRAP} ${FILL} pb-8 pt-20 lg:pb-18 lg:pt-12`}>
        <div>
          <h2 id="close-title" className="max-w-2xl text-[2rem] leading-[1.08] text-balance sm:text-[2.75rem]">
            Unseat is free for every agent you add
          </h2>
          <p className="mt-4 max-w-xl text-lg leading-relaxed text-muted-foreground">
            The code is yours to read, run and change under the MIT licence.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <ButtonLink href={LINKS.deploy}>
              <VercelMark />
              Deploy to Vercel
            </ButtonLink>
            <ButtonLink href={LINKS.repo} variant="secondary">
              View the code on GitHub
            </ButtonLink>
          </div>
          {/* The name set as wide as the page: the logo, not a heading. */}
          <svg viewBox="0 0 1000 206" aria-hidden="true" className="mt-12 block h-auto w-full fill-foreground">
            <text x="-6" y="200" textLength="1010" lengthAdjust="spacingAndGlyphs" className="text-[272px] font-medium tracking-[-0.05em]">
              Unseat
            </text>
          </svg>
        </div>

        <div className="mt-8 flex flex-col gap-4 border-t pt-5 md:flex-row md:items-center md:justify-between">
          <p className="text-sm text-muted-foreground">
            Unseat ·{" "}
            <a href={LINKS.license} target="_blank" rel="noopener" className="landing-link">
              MIT licence
            </a>{" "}
            · 2026
          </p>
          {/* -ml-2.5 lines the first link's text up with the page edge; the
              padding is there to make each link a 44px tap target. */}
          <div className="-ml-2.5 flex flex-wrap items-center gap-x-1 gap-y-2 md:ml-0">
            <ul className="flex flex-wrap items-center">
              {FOOTER_LINKS.map((link) => (
                <li key={link.label}>
                  <a
                    href={link.href}
                    {...(link.href.startsWith("http") ? { target: "_blank", rel: "noopener" } : {})}
                    className="inline-flex min-h-11 items-center px-2.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
            <ThemeSwitcher className="ml-2.5 md:ml-1" />
          </div>
        </div>
      </div>
    </footer>
  );
}
