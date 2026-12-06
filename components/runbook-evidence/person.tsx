// A person in the report: their name, and for a stakeholder (who has no
// account, so the address is the record) their email on its own muted line.

import type { EvidenceActorDto } from "@/lib/services/runbook-evidence";

/**
 * An email address that may only wrap right after the "@". Browsers
 * otherwise break at the hyphen in a domain ("acme-" / "robotics.example"),
 * which reads like two addresses on paper.
 */
export function EmailAddress({ address }: { address: string }) {
  const at = address.lastIndexOf("@");
  if (at < 0) return <span className="break-all">{address}</span>;
  return (
    <>
      <span className="whitespace-nowrap">{address.slice(0, at + 1)}</span>
      <wbr />
      <span className="whitespace-nowrap">{address.slice(at + 1)}</span>
    </>
  );
}

export function PersonLines({ name, email }: { name: string; email: string | null }) {
  return (
    <>
      <span className="block break-words">{name}</span>
      {email && (
        <span className="block text-[0.75rem] text-muted-foreground">
          <EmailAddress address={email} />
        </span>
      )}
    </>
  );
}

export function ActorLines({ actor }: { actor: EvidenceActorDto }) {
  return <PersonLines name={actor.label} email={actor.email} />;
}
