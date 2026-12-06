"use client";

// The ticket's Links panel: other tickets connected to this one, grouped by
// how they relate ("Duplicate of", "Split off", ...), each with its status.
// Agents add and remove related and duplicate links here; links made by a
// merge, split or clone can only be undone by that operation, so they have
// no remove button. A linked ticket in a department the agent can't see is
// listed without its number or subject.

import { EyeOff, Plus, X } from "lucide-react";
import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { removeLinkAction } from "@/app/(app)/tickets/[number]/link-actions";
import type { TicketLinkDto } from "@/lib/services/ticket-links";
import { groupLinks } from "@/lib/services/ticket-links-labels";
import { cn } from "@/lib/utils";
import { Chip, StatusChip, STATUS_LABEL } from "./chips";
import { LinkTicketDialog } from "./link-ticket-dialog";

const QUIET =
  "press inline-flex min-h-11 items-center gap-1 rounded-md px-1.5 text-[0.8rem] outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8";

function OtherTicket({ link }: { link: TicketLinkDto }) {
  if (!link.other) {
    return (
      <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-[0.82rem] text-muted-foreground">
        <EyeOff aria-hidden className="size-3.5 shrink-0" />A ticket you can&apos;t see
      </span>
    );
  }
  const { number, subject, status, merged } = link.other;
  return (
    <>
      <Link
        href={`/tickets/${number}`}
        title={`#${number} ${subject}`}
        className="min-w-0 flex-1 truncate rounded-sm text-[0.84rem] outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:hover:underline underline-offset-2"
      >
        <span className="font-mono text-[0.78rem] text-link">#{number}</span> {subject}
      </Link>
      {/* A merged ticket is closed; "Merged" says why. */}
      {merged ? (
        <Chip className="shrink-0 text-muted-foreground">Merged</Chip>
      ) : (
        status in STATUS_LABEL && <StatusChip status={status as keyof typeof STATUS_LABEL} className="shrink-0" />
      )}
    </>
  );
}

export function LinksPanel({ number, links, canAdd }: { number: number; links: TicketLinkDto[]; canAdd: boolean }) {
  const id = useId();
  const [linking, setLinking] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const groups = groupLinks(links);

  const remove = (link: TicketLinkDto) =>
    start(async () => {
      const result = await removeLinkAction(number, link.id);
      setStatus({ ok: result.ok, text: result.message });
    });

  return (
    <section aria-labelledby={id} className="min-w-0 rounded-xl border bg-card px-4 py-4">
      <h2 id={id} className="mb-3 text-[0.72rem] font-medium tracking-wide text-muted-foreground uppercase">
        Links
      </h2>

      {groups.length === 0 ? (
        <p className="text-[0.8rem] text-muted-foreground">No linked tickets. Link related requests or duplicates to keep them together.</p>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {groups.map((group) => (
            <div key={group.label} className="min-w-0">
              <h3 className="mb-1 text-[0.75rem] text-muted-foreground">{group.label}</h3>
              <ul className="grid grid-cols-1 gap-0.5">
                {group.links.map((link) => (
                  <li key={link.id} className="flex min-h-9 items-center gap-2">
                    <OtherTicket link={link} />
                    {link.removable && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => remove(link)}
                        aria-label={link.other ? `Remove link to #${link.other.number}` : "Remove link"}
                        className={cn(
                          QUIET,
                          "min-w-11 shrink-0 justify-center text-muted-foreground sm:min-w-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                        )}
                      >
                        <X aria-hidden className="size-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {canAdd && (
        <button
          type="button"
          onClick={() => setLinking(true)}
          className={cn(QUIET, "mt-2 -ml-1.5 font-medium text-link [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}
        >
          <Plus aria-hidden className="size-3.5" />
          Link a ticket
        </button>
      )}

      {status && (
        <p role={status.ok ? "status" : "alert"} className={cn("mt-2 text-[0.78rem]", status.ok ? "text-muted-foreground" : "text-destructive")}>
          {status.text}
        </p>
      )}

      <LinkTicketDialog number={number} open={linking} onOpenChange={setLinking} onLinked={(text) => setStatus({ ok: true, text })} />
    </section>
  );
}
