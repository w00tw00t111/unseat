// The first screen: what Unseat is, who it is for and what it costs on the
// left, the real ticket view on the right with the triage card over it.

import { AppWindow } from "./app-window";
import { ButtonLink, LINKS, VercelMark } from "./links";
import { WRAP } from "./section-head";
import { Shot } from "./shot";
import { TriageCard } from "./triage-card";

export function Hero() {
  return (
    <section id="top" className="landing-ground relative overflow-hidden" aria-labelledby="hero-title">
      <div className={`relative z-[1] ${WRAP} flex min-h-svh flex-col justify-center pb-8 pt-20 lg:pb-10 lg:pt-24`}>
        <div className="hero-text grid gap-8 lg:grid-cols-2 lg:items-start lg:gap-x-6">
          <div data-enter>
            <p className="mono text-[0.8125rem] text-muted-foreground">MIT licence · open source</p>
            <h1 id="hero-title" className="mt-4 text-[2.5rem] leading-[1.02] text-balance sm:text-6xl lg:text-[4.25rem]">
              Open-source helpdesk for IT teams, $0&nbsp;per&nbsp;seat
            </h1>
            <p className="mt-4 max-w-[34rem] text-base sm:mt-5 sm:text-lg leading-relaxed text-muted-foreground text-pretty">
              Requests arrive by email. Unseat sorts each ticket, answers from your knowledge base when it can, and hands the rest to your
              team with a draft reply. Bring your own OpenAI or Anthropic key.
            </p>
            <div className="mt-6 flex flex-wrap gap-3 sm:mt-7">
              <ButtonLink href={LINKS.deploy}>
                <VercelMark />
                Deploy to Vercel
              </ButtonLink>
              <ButtonLink href="#deploy" variant="secondary">
                Run it with Docker
              </ButtonLink>
            </div>
          </div>

          <div data-enter-late className="relative min-w-0">
            {/* On phones the window shows the top of the ticket only, so the
                hero and its buttons fit on the first screen. */}
            <AppWindow>
              <div className="max-md:max-h-48 max-md:overflow-hidden">
                <Shot
                  name="ticket"
                  width={828}
                  height={600}
                  priority
                  sizes="(min-width: 1200px) 588px, (min-width: 1024px) 50vw, 100vw"
                  alt="A ticket in Unseat: the AI set the category to Hardware, the priority to High and the device type to Laptop, then wrote a draft reply that only agents can see."
                />
              </div>
            </AppWindow>
            <div className="absolute bottom-8 left-6 hidden md:block">
              <TriageCard />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
