"use client";

// Approve or reject, with a reason (needed to reject). Once decided, the card
// shows who decided, when and why. A rejection keeps the tasks that wait on
// this one on hold and tells the runbook's assignee.

import { CircleCheck, CircleX, ShieldQuestion } from "lucide-react";
import { useState, useTransition } from "react";
import { Label } from "@/components/shell/form-controls";
import { Textarea } from "@/components/ui/textarea";
import type { ApprovalDto } from "@/lib/services/runbook-tasks";
import { cn } from "@/lib/utils";
import { decideApprovalAction } from "./approval-actions";

const BUTTON =
  "press inline-flex h-11 items-center justify-center rounded-lg px-3.5 text-[0.85rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 sm:h-9";
const SECONDARY = cn(BUTTON, "border bg-card [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary");
const PRIMARY = cn(BUTTON, "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85");

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export function ApprovalForm({ number, approval }: { number: number; approval: ApprovalDto }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (approval.status !== "proposed") {
    const approved = approval.status === "approved";
    const Icon = approved ? CircleCheck : CircleX;
    return (
      <section aria-label="Approval" className="rounded-xl border bg-card p-4">
        <p className="flex items-center gap-2 text-[0.9rem] font-medium">
          <Icon aria-hidden className={cn("size-4", approved ? "text-success" : "text-destructive")} />
          {approved ? "Approved" : "Rejected"}
          {approval.decidedBy && <span className="font-normal text-muted-foreground">by {approval.decidedBy}</span>}
          {approval.decidedAt && <span className="font-normal text-muted-foreground">· {when(approval.decidedAt)}</span>}
        </p>
        {approval.reason && <p className="mt-2 text-[0.85rem] leading-relaxed whitespace-pre-wrap text-muted-foreground">{approval.reason}</p>}
        {!approved && <p className="mt-2 text-[0.8rem] text-muted-foreground">The tasks that wait on this one stay on hold. Cancel the runbook or start a new one.</p>}
      </section>
    );
  }

  const decide = (decision: "approved" | "rejected") => {
    setError(null);
    start(async () => {
      const result = await decideApprovalAction({ number, decision, reason: reason.trim() || undefined });
      if (!result.ok) setError(result.message);
    });
  };

  return (
    <section aria-label="Approval" className="rounded-xl border bg-card p-4">
      <p className="flex items-center gap-2 text-[0.9rem] font-medium">
        <ShieldQuestion aria-hidden className="size-4 text-muted-foreground" />
        Waiting for a decision
      </p>
      {approval.byLink && (
        <p className="mt-1 text-[0.8rem] text-muted-foreground">The approver was emailed a link. You can still decide here; their link then stops working.</p>
      )}
      <div className="mt-3 grid gap-1.5">
        <Label htmlFor="approval-reason">Reason (needed to reject)</Label>
        <Textarea
          id="approval-reason"
          rows={2}
          maxLength={2000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "approval-error" : undefined}
          className="bg-background"
        />
        {error && (
          <p id="approval-error" role="alert" className="text-[0.8rem] text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" disabled={pending} onClick={() => decide("rejected")} className={SECONDARY}>
          Reject request
        </button>
        <button type="button" disabled={pending} onClick={() => decide("approved")} className={PRIMARY}>
          Approve request
        </button>
      </div>
    </section>
  );
}
