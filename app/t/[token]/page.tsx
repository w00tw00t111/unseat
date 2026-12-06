// /t/<secret>: one runbook task for someone without a login (HR, a manager,
// facilities, finance), opened from the link they were emailed. It shows the
// task's title, instructions and due date, and nothing else from the help
// desk. "Mark done" (or Approve / Reject for an approval) works once.
//
// Outside the signed-in area on purpose, and without the app's navigation.
// Opening the page records nothing, because mail scanners open links on
// their own; using it does (lib/services/runbook-tasks.ts).

import type { Metadata } from "next";
import { connection } from "next/server";
import { PROSE_CLASSES } from "@/components/kb/prose";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { formatDue, taskForLink } from "@/lib/services/runbook-tasks";
import { TaskForm } from "./task-form";

// The URL holds a secret: keep it out of search engines and other sites' logs.
export const metadata: Metadata = { title: "Your task", robots: { index: false, follow: false }, referrer: "no-referrer" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

function Shell({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex h-14 items-center justify-between px-4 sm:px-6">
        <span className="text-[0.95rem] font-semibold tracking-tight">{name}</span>
        <ThemeSwitcher />
      </header>
      <main className="flex flex-1 justify-center px-4 pt-[6vh] pb-20 sm:px-6">{children}</main>
    </div>
  );
}

export default async function TaskLinkPage({ params }: PageProps<"/t/[token]">) {
  await connection();
  const { token } = await params;
  const task = await taskForLink(token);

  if (task.state === "invalid") {
    return (
      <Shell name="Your task">
        <div className="enter w-full max-w-md pt-[6vh]">
          <h1 className="text-2xl">This link no longer works</h1>
          <p className="mt-2 text-[0.9rem] leading-relaxed text-muted-foreground">
            The step may already be done, or the link has expired. If something still needs doing, reply to the email that sent you here.
          </p>
        </div>
      </Shell>
    );
  }

  return (
    <Shell name={task.helpdesk}>
      <article className="enter w-full max-w-xl">
        <p className="text-[0.8rem] font-medium tracking-wide text-muted-foreground uppercase">{task.isApproval ? "Approval needed" : "A step for you"}</p>
        <h1 className="mt-2 text-2xl leading-tight text-balance">{task.title}</h1>
        {task.dueAt && (
          <p className="mt-2 text-[0.9rem] text-muted-foreground">
            Due <time dateTime={task.dueAt}>{formatDue(new Date(task.dueAt), task.timeZone)}</time>
          </p>
        )}
        {task.instructionsHtml && (
          <section aria-label="Instructions" className="mt-6 rounded-xl border bg-card p-5">
            {/* Rendered by the KB's safe Markdown renderer (escaped, no raw HTML). */}
            <div className={PROSE_CLASSES} dangerouslySetInnerHTML={{ __html: task.instructionsHtml }} />
          </section>
        )}
        <TaskForm token={token} isApproval={task.isApproval} helpdesk={task.helpdesk} />
      </article>
    </Shell>
  );
}
