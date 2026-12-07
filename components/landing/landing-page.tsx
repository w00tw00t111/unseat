// The public page at / for signed-out visitors: what Unseat is, the product
// in real screenshots (inbox, workflows, HR runbooks, reports and Power BI), how to install it, and the questions people ask.
//
// It reads nothing from the database, so it renders once at build time and
// is served as a static file: fast, and it can't fail when the database is
// down. The proxy decides who sees it (signed-in agents go to /tickets, a new
// install goes to /setup).
//
// The page is three blocks side by side in <body>: the bar, the sections and
// the footer. Each carries the `landing` class that scopes landing.css.

import "./landing.css";
import { LandingFooter } from "./closing";
import { DeploySection } from "./deploy-section";
import { InboxSection, ReportsSection, RulesSection } from "./features";
import { Hero } from "./hero";
import { HowItWorks } from "./how-it-works";
import { LandingNav } from "./nav";
import { Questions } from "./questions";
import { RunbooksSection } from "./runbooks-section";

export function LandingPage() {
  return (
    <>
      <LandingNav />
      <main id="main" className="landing">
        <Hero />
        <HowItWorks />
        <InboxSection />
        <RulesSection />
        <RunbooksSection />
        <ReportsSection />
        <DeploySection />
        <Questions />
      </main>
      <LandingFooter />
    </>
  );
}
