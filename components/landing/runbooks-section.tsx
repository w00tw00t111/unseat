// HR Runbooks: onboarding and offboarding as a ticket per person with a task
// ticket per step. Three short points beside the real Runbook panel, the
// same shape as "How a ticket moves", so the page keeps one rhythm.

import { AppWindow } from "./app-window";
import { FILL, SCREEN, SectionHead, WRAP } from "./section-head";
import { Shot } from "./shot";

const POINTS = [
  {
    title: "Plans every task from one date",
    body: "Pick a template, enter the start date and check the plan. Each task is due a set number of business days from it.",
  },
  {
    title: "Reaches people who never sign in",
    body: "Managers, HR and facilities get their task by email link. A task waits until the ones it needs are done.",
  },
  {
    title: "Ends with an evidence report",
    body: "Who did each step and when, ready for an audit. An offboarding can stay confidential until access ends.",
  },
];

export function RunbooksSection() {
  return (
    <section id="runbooks" aria-labelledby="runbooks-title" className={`border-t bg-card/60 ${SCREEN}`}>
      <div className={`${WRAP} ${FILL} py-20 lg:py-16`}>
        <SectionHead wide id="runbooks-title" title="Onboarding and offboarding runbooks for HR and IT">
          A ticket for the person and a task ticket for every step. HR can ask for one through an intake form.
        </SectionHead>
        <div className="mt-12 grid gap-12 lg:grid-cols-2 lg:items-start lg:gap-x-6">
          <ol className="space-y-8 lg:pr-12">
            {POINTS.map((point, i) => (
              <li key={point.title}>
                <p className="flex items-baseline gap-3 text-lg font-medium">
                  <span className="mono text-sm text-primary dark:text-link">0{i + 1}</span>
                  {point.title}
                </p>
                <p className="mt-1.5 leading-relaxed text-muted-foreground">{point.body}</p>
              </li>
            ))}
          </ol>
          <AppWindow className="landing-zoom min-w-0">
            {/* Phones get a closer crop of the task list, so the words stay
                readable; only the crop on screen is downloaded. */}
            <div className="md:hidden">
              <Shot
                name="runbook-phone"
                width={760}
                height={908}
                sizes="100vw"
                alt="An onboarding runbook for Morgan Diaz, a field engineer, starting Monday 28 December: 3 of 13 tasks done, from the manager's approval to the account, groups and MFA."
              />
            </div>
            <div className="hidden md:block">
              <Shot
                name="runbook"
                width={1200}
                height={724}
                sizes="(min-width: 1200px) 588px, (min-width: 1024px) 50vw, 100vw"
                alt="An onboarding runbook for Morgan Diaz, a field engineer: 3 of 13 tasks done. The manager's approval, the HR paperwork and the laptop are done; the account and groups are to do; MFA and device enrollment wait for them."
              />
            </div>
          </AppWindow>
        </div>
      </div>
    </section>
  );
}
