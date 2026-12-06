"use client";

// "Mark done" with an optional note, or Approve / Reject (a reason is needed
// to reject). After it's used, the page says so and the link stops working.

import { CircleCheck, CircleX } from "lucide-react";
import { useActionState } from "react";
import { FormMessage, Label } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { completeTaskLinkAction, type TaskLinkState } from "./actions";

const DONE_TEXT = {
  done: { title: "Marked done", detail: "Thanks. The team can see it's done, and this link has stopped working." },
  approved: { title: "Approved", detail: "Thanks. The next steps can go ahead, and this link has stopped working." },
  rejected: { title: "Rejected", detail: "Thanks. The team has your reason and will follow up. This link has stopped working." },
} as const;

export function TaskForm({ token, isApproval, helpdesk }: { token: string; isApproval: boolean; helpdesk: string }) {
  const [state, formAction, pending] = useActionState<TaskLinkState, FormData>(completeTaskLinkAction.bind(null, token), { status: "idle" });

  if (state.status === "done" || state.status === "approved" || state.status === "rejected") {
    const text = DONE_TEXT[state.status];
    const Icon = state.status === "rejected" ? CircleX : CircleCheck;
    return (
      <div role="status" className="enter mt-8 rounded-xl border bg-card p-5">
        <Icon aria-hidden className={state.status === "rejected" ? "size-6 text-muted-foreground" : "size-6 text-success"} />
        <h2 className="mt-3 text-lg">{text.title}</h2>
        <p className="mt-1 text-[0.9rem] leading-relaxed text-muted-foreground">{text.detail}</p>
      </div>
    );
  }

  if (state.status === "invalid") {
    return (
      <div className="mt-8">
        <FormMessage tone="error">This link no longer works. The step may already be done. Reply to the email from {helpdesk} if something still needs doing.</FormMessage>
      </div>
    );
  }

  const noteError = state.status === "needs_reason";
  return (
    <form action={formAction} className="mt-8 grid gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor="task-note">{isApproval ? "Reason (needed to reject)" : "Note (optional)"}</Label>
        <Textarea
          id="task-note"
          name="note"
          rows={3}
          maxLength={4000}
          defaultValue={noteError ? state.note : ""}
          aria-invalid={noteError || undefined}
          aria-describedby={noteError ? "task-note-error" : undefined}
          className="bg-card"
          placeholder={isApproval ? "Why it's rejected, or anything the team should know" : "Anything the team should know"}
        />
        {noteError && (
          <p id="task-note-error" role="alert" className="text-[0.8rem] text-destructive">
            Say why you&apos;re rejecting it.
          </p>
        )}
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {isApproval ? (
          <>
            <Button type="submit" name="action" value="rejected" variant="outline" disabled={pending} className="press h-11 sm:h-9 sm:px-5">
              Reject
            </Button>
            <Button type="submit" name="action" value="approved" disabled={pending} className="press h-11 sm:h-9 sm:px-5">
              Approve
            </Button>
          </>
        ) : (
          <Button type="submit" name="action" value="done" disabled={pending} className="press h-11 sm:h-9 sm:px-5">
            Mark done
          </Button>
        )}
      </div>
    </form>
  );
}
