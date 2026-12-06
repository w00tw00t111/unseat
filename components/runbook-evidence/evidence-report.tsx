// The evidence report as a document: the runbook's header (person, key
// date, template and version, when it started and finished), then the
// tasks, approvals, task-link uses and runbook history, all from the ticket
// history. Styled like a printed record, dense and plain, so the same markup
// reads well on screen (light or dark) and on paper (see print-styles.tsx).

import type { EvidenceReportDto } from "@/lib/services/runbook-evidence";
import { ApprovalsTable, HistoryList, LinkUsesTable, TasksTable } from "./evidence-tables";
import { calendarDate, stamp } from "./format";
import { PersonLines } from "./person";

const KIND = {
  onboarding: { title: "Onboarding", anchor: "Start date" },
  offboarding: { title: "Offboarding", anchor: "Last working day" },
} as const;
const STATE_LABEL = { requested: "Requested, not started", active: "In progress", complete: "Complete", cancelled: "Cancelled" } as const;
const ROLE_LABEL = { hr: "HR", manager: "Manager", facilities: "Facilities", finance: "Finance" } as const;

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[0.72rem] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words">{children}</dd>
    </div>
  );
}

function Section({ id, title, count, children }: { id: string; title: string; count?: number; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-8 print:mt-6">
      <h2 id={id} className="flex items-baseline gap-2 border-b pb-1.5 text-[0.9rem] font-semibold">
        {title}
        {count !== undefined && <span className="text-[0.78rem] font-normal text-muted-foreground tabular-nums">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

export function EvidenceReport({ report }: { report: EvidenceReportDto }) {
  const { runbook: rb, timeZone: tz } = report;
  const kind = KIND[rb.kind];
  const s = rb.subject;

  return (
    <article id="evidence-report" aria-labelledby="evidence-title" className="mx-auto w-full max-w-5xl px-4 pb-12 sm:px-6">
      <header className="border-b pb-4">
        <p className="text-[0.75rem] font-medium tracking-wide text-muted-foreground uppercase">
          Evidence report · {kind.title} runbook #{rb.ticketNumber}
          {rb.confidential && " · Confidential"}
        </p>
        <h1 id="evidence-title" className="mt-1 text-[1.35rem] font-semibold tracking-tight break-words">
          {s.name}
        </h1>
        {(s.title || s.department) && <p className="text-[0.88rem] text-muted-foreground break-words">{[s.title, s.department].filter(Boolean).join(", ")}</p>}
      </header>

      <dl className="grid gap-x-6 gap-y-3 py-4 text-[0.85rem] sm:grid-cols-3 print:grid-cols-3">
        <Fact label={kind.anchor}>
          <span className="tabular-nums">{calendarDate(rb.anchorDate)}</span>
        </Fact>
        <Fact label="Access ends (cut-off)">{rb.cutoffAt ? <span className="tabular-nums">{stamp(rb.cutoffAt, tz)}</span> : "No cut-off"}</Fact>
        <Fact label="State">
          {STATE_LABEL[rb.state]}
          <span className="text-muted-foreground tabular-nums">
            {" "}
            · {rb.progress.done} of {rb.progress.total} tasks done
          </span>
        </Fact>
        <Fact label="Template">
          {rb.template ? (
            <>
              {rb.template.name}
              {/* Kept on one line so a long template name never strands "version 2". */}
              {rb.template.version !== null && <>{" "}<span className="whitespace-nowrap text-muted-foreground">· version {rb.template.version}</span></>}
            </>
          ) : (
            "None"
          )}
        </Fact>
        <Fact label="Started">{rb.startedAt ? <span className="tabular-nums">{stamp(rb.startedAt, tz)}</span> : "Not started"}</Fact>
        <Fact label="Completed">{rb.completedAt ? <span className="tabular-nums">{stamp(rb.completedAt, tz)}</span> : "Not completed"}</Fact>
        <Fact label="People involved">
          {rb.stakeholders.length === 0
            ? "Nobody named"
            : rb.stakeholders.map((p) => (
                <span key={p.role} className="mb-1 block last:mb-0">
                  <PersonLines name={p.name ? `${ROLE_LABEL[p.role]}: ${p.name}` : ROLE_LABEL[p.role]} email={p.email} />
                </span>
              ))}
        </Fact>
      </dl>

      <Section id="evidence-tasks" title="Tasks" count={report.tasks.length}>
        <TasksTable tasks={report.tasks} timeZone={tz} generatedAt={report.generatedAt} />
      </Section>
      <Section id="evidence-approvals" title="Approvals" count={report.approvals.length}>
        <ApprovalsTable approvals={report.approvals} timeZone={tz} />
      </Section>
      <Section id="evidence-links" title="Task link uses" count={report.linkUses.length}>
        <LinkUsesTable uses={report.linkUses} timeZone={tz} />
      </Section>
      <Section id="evidence-history" title="Runbook history">
        <HistoryList history={report.history} timeZone={tz} />
      </Section>

      <footer className="mt-8 border-t pt-3 text-[0.75rem] text-muted-foreground">
        Generated {stamp(report.generatedAt, tz)} from the ticket history of runbook #{rb.ticketNumber}. All times are in {tz}.
      </footer>
    </article>
  );
}
