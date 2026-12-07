// The questions an IT lead asks before installing a helpdesk with AI in it.
// Plain <details> elements: they open and close without any script. The two
// about the AI acting alone start open, because they are asked first.

import { Plus } from "lucide-react";
import { ButtonLink, LINKS } from "./links";
import { SCREEN, SectionHead, WRAP } from "./section-head";
import { Shot } from "./shot";

const QUESTIONS = [
  {
    q: "Does it work without an AI key?",
    a: "Yes. Without a key Unseat is a plain helpdesk: email in, the inbox, fields, workflows, SLAs, runbooks and reports all work.",
  },
  {
    open: true,
    q: "Can the AI email a requester on its own?",
    a: "Only when an admin turns on auto-send, only with an answer from a published article, and only above the confidence threshold you set. Otherwise it writes a draft.",
  },
  {
    open: true,
    q: "What can the AI change?",
    a: "Ticket fields, the summary, drafts and internal notes. It never changes users, settings, workflows or other tickets.",
  },
  {
    q: "Where does our data live?",
    a: "In your own Postgres database. Raw emails and attachments go to your own blob storage.",
  },
  {
    q: "Who signs in?",
    a: "Admins and agents, by invite. People who email support never need an account.",
  },
  {
    q: "What does it cost?",
    a: "Unseat is free under the MIT licence, for any number of agents. You pay your host and your AI provider directly.",
  },
];

export function Questions() {
  return (
    <section id="questions" aria-labelledby="questions-title" className={`border-b ${SCREEN}`}>
      <div className={`${WRAP} grid gap-12 py-20 lg:grid-cols-2 lg:gap-x-6 lg:py-16`}>
        <div className="lg:pr-12">
          <SectionHead id="questions-title" title="Questions from IT teams">
            Most are about what the AI may do on its own. The answer is a switch only an admin can turn on.
          </SectionHead>
          {/* The switch itself, as it looks in Settings. */}
          <div className="landing-zoom mt-8 overflow-hidden rounded-xl border bg-card shadow-sm">
            <Shot
              name="auto-send"
              width={720}
              height={216}
              sizes="(min-width: 1200px) 460px, 100vw"
              alt="The automatic replies setting: a switch that lets the AI send answers by itself, and a confidence threshold set to 80%."
            />
          </div>
        </div>
        <div>
          <div className="divide-y border-y">
            {QUESTIONS.map((item) => (
              <details key={item.q} open={"open" in item} className="group">
                <summary className="flex min-h-14 cursor-pointer items-center justify-between gap-6 py-4 text-lg font-medium outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
                  {item.q}
                  <Plus className="chevron size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                </summary>
                <p className="max-w-xl pb-5 leading-relaxed text-muted-foreground">{item.a}</p>
              </details>
            ))}
          </div>
          <ButtonLink href={LINKS.repo} variant="secondary" className="mt-8">
            View the code on GitHub
          </ButtonLink>
        </div>
      </div>
    </section>
  );
}
