// Where the landing page links to, and the two button styles it uses.
// Plain <a> tags on purpose: the page needs no client-side routing, and every
// link works before (or without) JavaScript.

import { deployButtonUrl, REPO_URL } from "@/lib/deploy/deploy-button";

export const LINKS = {
  deploy: deployButtonUrl(),
  repo: REPO_URL,
  readme: `${REPO_URL}#readme`,
  dockerSteps: `${REPO_URL}#docker`,
  license: `${REPO_URL}/blob/main/LICENSE`,
  justCommitIt: "https://justcommitit.com",
  signIn: "/login",
} as const;

type ButtonLinkProps = {
  href: string;
  children: React.ReactNode;
  variant?: "primary" | "secondary";
  className?: string;
};

/** A link styled as a button, at least 44px tall so it is easy to tap. */
export function ButtonLink({ href, children, variant = "primary", className = "" }: ButtonLinkProps) {
  const external = href.startsWith("http");
  const look =
    variant === "primary"
      ? "bg-primary text-primary-foreground hover:bg-primary/90"
      : "border border-foreground/15 bg-card text-foreground hover:border-foreground/30 hover:bg-accent";
  return (
    <a
      href={href}
      {...(external ? { target: "_blank", rel: "noopener" } : {})}
      className={`landing-press inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-full px-5 text-[0.9375rem] font-medium outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${look} ${className}`}
    >
      {children}
    </a>
  );
}

/** The triangle mark next to the deploy button, so it reads as Vercel's. */
export function VercelMark() {
  return (
    <svg viewBox="0 0 76 65" aria-hidden="true" className="size-3.5 fill-current">
      <path d="M37.53 0 75.06 65H0z" />
    </svg>
  );
}
