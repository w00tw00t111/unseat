// How a ticket moves: three short steps beside the flow diagram.

import { LanesDiagram } from "./lanes-diagram";
import { FILL, SCREEN, SectionHead, WRAP } from "./section-head";

const STEPS = [
  {
    title: "Reads the email",
    body: "New mail opens a ticket. Replies join it by their email headers or the [#123] in the subject.",
  },
  {
    title: "Sets the fields",
    body: "Category, priority, a one-line summary, and any field you mark as one the AI may fill.",
  },
  {
    title: "Answers or drafts",
    body: "With auto-send on, it replies from a published article when it is confident enough. Otherwise it drafts a reply for an agent.",
  },
];

export function HowItWorks() {
  return (
    <section id="how" aria-labelledby="how-title" className={`border-t ${SCREEN}`}>
      <div className={`${WRAP} ${FILL} py-20 lg:py-16`}>
        <SectionHead id="how-title" title="How a ticket moves through Unseat">
          Every step lands in the ticket&apos;s history, so you can see what the AI changed and why.
        </SectionHead>
        <div className="mt-14 grid gap-12 lg:grid-cols-2 lg:items-center lg:gap-x-6">
          <ol className="space-y-8 lg:pr-12">
            {STEPS.map((step, i) => (
              <li key={step.title}>
                <p className="flex items-baseline gap-3 text-lg font-medium">
                  <span className="mono text-sm text-primary dark:text-link">0{i + 1}</span>
                  {step.title}
                </p>
                <p className="mt-1.5 leading-relaxed text-muted-foreground">{step.body}</p>
              </li>
            ))}
          </ol>
          <div className="rounded-2xl border bg-card p-5 sm:p-8">
            <LanesDiagram />
          </div>
        </div>
      </div>
    </section>
  );
}
