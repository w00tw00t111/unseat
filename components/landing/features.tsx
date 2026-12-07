// The product, section by section: the inbox big, then fields and workflows
// side by side, then reports beside the Power BI connection. Each picture is
// a real screenshot of the app with fictional data.

import { Lock } from "lucide-react";
import { AppWindow } from "./app-window";
import { FILL, SCREEN, SectionHead, WRAP } from "./section-head";
import { Shot } from "./shot";

export function InboxSection() {
  return (
    <section id="features" aria-labelledby="inbox-title" className={`border-t bg-card/60 ${SCREEN}`}>
      <div className={`${WRAP} ${FILL} py-20 lg:py-16`}>
        <SectionHead wide id="inbox-title" title="One inbox for every request">
          Views for Mine, Unassigned, All open and AI-resolved. Search by ticket number, or filter by status, priority, assignee and any
          field you add.
        </SectionHead>
        <AppWindow className="mt-10">
          {/* Phones get a closer crop of the ticket list, so the words stay
              readable; only the crop on screen is downloaded. */}
          <div className="md:hidden">
            <Shot
              name="inbox-phone"
              width={760}
              height={680}
              sizes="100vw"
              alt="The Unseat inbox with eight tickets from Acme Robotics staff, each with its status. Two are marked AI resolved."
            />
          </div>
          <div className="hidden md:block">
            <Shot
              name="inbox"
              width={1440}
              height={720}
              sizes="(min-width: 1200px) 1136px, 100vw"
              alt="The Unseat inbox with eight tickets from Acme Robotics staff, each with its status, priority, assignee and age. Two are marked AI resolved."
            />
          </div>
        </AppWindow>
      </div>
    </section>
  );
}

export function RulesSection() {
  return (
    <section id="rules" aria-labelledby="rules-title" className={`border-t ${SCREEN}`}>
      <div className={`${WRAP} ${FILL} py-20 lg:py-16`}>
        <SectionHead wide id="rules-title" title="Custom fields and workflows for your helpdesk">
          No code and no consultant. Every field can be filtered, reported on and used in a rule.
        </SectionHead>
        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          <FeatureCard
            title="Adds the fields your team asks for"
            body="Ten field types, from dropdowns to dates. Mark one as needed to resolve, or as one the AI may fill."
          >
            <div className="landing-zoom overflow-hidden rounded-lg border shadow-sm">
              <Shot
                name="fields"
                width={800}
                height={270}
                sizes="(min-width: 1024px) 560px, 100vw"
                alt="The ticket fields settings: Device type, Affected app and Office, each a dropdown the AI may fill. Office is needed to resolve."
              />
              </div>
          </FeatureCard>
          <FeatureCard
            title="Routes support tickets with when, if and then"
            body="Check a rule against recent tickets before you save it, then let it set fields, add tags or leave a note."
          >
            <div className="landing-zoom overflow-hidden rounded-lg border shadow-sm">
              <Shot
                name="workflow"
                width={768}
                height={486}
                sizes="(min-width: 1024px) 560px, 100vw"
                alt="A workflow rule: when a ticket is created, if the subject contains vpn or the affected app is VPN, a check of recent tickets finds one match."
              />
              </div>
          </FeatureCard>
        </div>
      </div>
    </section>
  );
}

export function ReportsSection() {
  return (
    <section id="reports" aria-labelledby="reports-title" className={`border-t ${SCREEN}`}>
      <div className={`${WRAP} ${FILL} py-20 lg:py-16`}>
        <SectionHead wide id="reports-title" title="Helpdesk reports, SLAs and Power BI">
          Volume, backlog, response times, SLA results and the AI cost of each ticket. Export any report as CSV, or build your own in
          Power BI.
        </SectionHead>
        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          <FeatureCard
            title="Measures support work, not seats"
            body="Group by agent, category or any custom field, over the dates you choose."
          >
            <div className="landing-zoom overflow-hidden rounded-lg border shadow-sm">
              <Shot
                name="reports"
                width={1124}
                height={630}
                sizes="(min-width: 1200px) 540px, 100vw"
                alt="The reports page: ticket volume over time, open backlog, median first response and resolution times, and SLA results."
              />
            </div>
          </FeatureCard>
          <FeatureCard
            title="Connects Power BI with a read-only login"
            body="Made in Settings. Names, emails and message text stay out until an admin shares them."
          >
            <ReportingViews />
          </FeatureCard>
        </div>
      </div>
    </section>
  );
}

// What the reporting login sees, drawn as the app draws a settings list
// rather than a screenshot: a real view name on each row, and the personal
// data schema shown switched off, as it is until an admin shares it.
const VIEWS = [
  { name: "reporting.tickets", body: "Status, priority, SLA and local dates" },
  { name: "reporting.sla_results", body: "Each target met, breached or running" },
  { name: "reporting.ticket_events", body: "Every change, personal values hidden" },
  { name: "reporting.ai_runs", body: "Tokens and cost of each AI step" },
  { name: "reporting.ticket_custom", body: "A column for each custom field" },
];

function ReportingViews() {
  return (
    <div data-ui className="overflow-hidden rounded-lg border bg-card text-sm shadow-sm">
      <div className="flex items-center gap-3 border-b px-4 py-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- a small static SVG */}
        <img src="/landing/icons/power-bi.svg" alt="" width={18} height={24} className="h-6 w-auto" />
        <p className="font-medium">Power BI</p>
        <span className="mono ml-auto rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">read-only login</span>
      </div>
      <ul aria-label="Reporting views Power BI reads" className="divide-y">
        {VIEWS.map((view) => (
          <li key={view.name} className="grid gap-0.5 px-4 py-2.5 sm:grid-cols-[13rem_1fr] sm:items-baseline sm:gap-4">
            <span className="mono text-[0.8125rem]">{view.name}</span>
            <span className="text-muted-foreground">{view.body}</span>
          </li>
        ))}
        <li className="flex items-center gap-3 bg-muted/50 px-4 py-2.5">
          <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="mono text-[0.8125rem] text-muted-foreground">reporting_pii</span>
          <span className="ml-auto text-muted-foreground">Not shared</span>
        </li>
      </ul>
    </div>
  );
}

/**
 * A feature: its title and one line on the column's edge, then the screenshot
 * on a muted panel, like the app's own canvas. Only the panel has a box, so
 * the text lines up with the rest of the page and pictures of different
 * heights still fill their panel.
 */
function FeatureCard({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  return (
    <article className="flex flex-col">
      <h3 className="text-xl">{title}</h3>
      <p className="mt-2 max-w-md leading-relaxed text-muted-foreground">{body}</p>
      <div className="mt-5 flex flex-1 flex-col justify-center rounded-2xl border bg-muted/60 p-4 sm:p-6">
        {children}
      </div>
    </article>
  );
}
