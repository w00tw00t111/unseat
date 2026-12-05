// The product, section by section: the inbox big, then fields and workflows
// side by side, then reports with the AI key settings. Each picture is a
// real screenshot of the app with fictional data.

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
            <Shot
              name="fields"
              width={800}
              height={270}
              sizes="(min-width: 1024px) 560px, 100vw"
              alt="The ticket fields settings: Device type, Affected app and Office, each a dropdown the AI may fill. Office is needed to resolve."
            />
          </FeatureCard>
          <FeatureCard
            title="Routes support tickets with when, if and then"
            body="Check a rule against recent tickets before you save it, then let it set fields, add tags or leave a note."
          >
            <Shot
              name="workflow"
              width={768}
              height={486}
              sizes="(min-width: 1024px) 560px, 100vw"
              alt="A workflow rule: when a ticket is created, if the subject contains vpn or the affected app is VPN, a check of recent tickets finds one match."
            />
          </FeatureCard>
        </div>
      </div>
    </section>
  );
}

export function ReportsSection() {
  return (
    <section id="reports" aria-labelledby="reports-title" className={`border-t bg-card/60 ${SCREEN}`}>
      <div className={`${WRAP} ${FILL} py-20 lg:py-16`}>
        <SectionHead wide id="reports-title" title="Helpdesk reports, SLAs and AI cost">
          Volume, backlog, response times, SLA results and the token cost of each ticket. Any report exports as CSV.
        </SectionHead>
        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          <FeatureCard
            title="Measures support work, not seats"
            body="Group by agent, category or any custom field, over the dates you choose."
          >
            <Shot
              name="reports"
              width={1124}
              height={630}
              sizes="(min-width: 1200px) 540px, 100vw"
              alt="The reports page: ticket volume over time, open backlog, median first response and resolution times, and SLA results."
            />
          </FeatureCard>
          <FeatureCard
            title="Uses your own OpenAI or Anthropic key"
            body="Stored encrypted, shown only by its last four characters. With no key, Unseat runs as a plain helpdesk."
          >
            <Shot
              name="ai-settings"
              width={720}
              height={400}
              sizes="(min-width: 1200px) 540px, 100vw"
              alt="The AI settings: Anthropic chosen as the provider, a saved key ending in 9xQ2, and the model name."
            />
          </FeatureCard>
        </div>
      </div>
    </section>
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
        <div className="landing-zoom overflow-hidden rounded-lg border shadow-sm">{children}</div>
      </div>
    </article>
  );
}
