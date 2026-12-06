"use server";

// The task page's one action. Public: no session. The secret in the URL is
// checked by the service (lib/services/runbook-tasks.ts), which records who
// used it and finishes the task as the system, naming the stakeholder.

import { after } from "next/server";
import { ValidationFailed } from "@/lib/errors";
import { completeTaskLink } from "@/lib/services/runbook-tasks";

export type TaskLinkState =
  | { status: "idle" }
  | { status: "done" | "approved" | "rejected" }
  | { status: "invalid" }
  | { status: "needs_reason"; note: string };

export async function completeTaskLinkAction(token: string, _prev: TaskLinkState, formData: FormData): Promise<TaskLinkState> {
  const action = String(formData.get("action") ?? "");
  const note = String(formData.get("note") ?? "").slice(0, 4000);
  if (action !== "done" && action !== "approved" && action !== "rejected") return { status: "invalid" };
  try {
    const result = await completeTaskLink({ secret: token, action, note: note || undefined });
    if (!result.ok) return { status: "invalid" };
    // Send what finishing the task set off (the next tasks' emails, workflows)
    // after answering; the sweep retries anything that fails.
    after(async () => {
      const { runTicketJobs } = await import("@/lib/services/intake");
      await runTicketJobs(result.taskId);
      await runTicketJobs(result.runbookTicketId);
    });
    return { status: result.action };
  } catch (error) {
    if (error instanceof ValidationFailed) return { status: "needs_reason", note };
    throw error;
  }
}
