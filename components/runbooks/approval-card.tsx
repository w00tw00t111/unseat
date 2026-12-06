// The Approve / Reject card on a runbook approval task. Server part: loads
// the approval for whoever is looking (nothing for a task that isn't an
// approval) and hands it to the client form.

import { getCurrentActor } from "@/lib/auth/session";
import { getApproval } from "@/lib/services/runbook-tasks";
import { ApprovalForm } from "./approval-form";

export async function ApprovalCard({ number }: { number: number }) {
  const actor = await getCurrentActor();
  if (!actor) return null;
  const approval = await getApproval(actor, { number });
  if (!approval) return null;
  return <ApprovalForm number={number} approval={approval} />;
}
