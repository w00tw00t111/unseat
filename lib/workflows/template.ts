// Placeholders in workflow notes and reply templates:
//   "Hi {{requester.name}}, we got ticket #{{ticket.number}} about {{ticket.subject}}."
//   "Device: {{custom.device_type}}"
//   "Thanks for contacting {{helpdesk.name}}."
//   "Merged {{merge.count}} duplicates: {{merge.secondary_numbers}}." (ticket.merged only)
//
// Unknown placeholders become empty text, never an error, so a renamed or
// archived field can't stop a workflow. Values are inserted as plain text;
// replies are sent as text email, so nothing here is ever treated as HTML.

export type TemplateContext = {
  ticket: { number: number; subject: string; status: string; priority: string; category: string | null };
  requester: { name: string | null; email: string };
  /** The helpdesk name from Settings (branding, else the organisation). Optional for old callers. */
  helpdesk?: { name: string };
  /** Custom values already formatted for people (option labels, "Yes"/"No"). */
  custom: Record<string, string>;
  /** Only on the ticket.merged trigger: the tickets this merge brought in. */
  merge?: { secondary_numbers: string; count: number };
};

/** The merge placeholders' values: "#102, #103" and 2. */
export function mergeTemplateValues(secondaryNumbers: readonly number[]): NonNullable<TemplateContext["merge"]> {
  return { secondary_numbers: secondaryNumbers.map((n) => `#${n}`).join(", "), count: secondaryNumbers.length };
}

const PLACEHOLDER = /\{\{\s*([a-z_]+)\.([a-z0-9_]+)\s*\}\}/gi;

export function renderTemplate(body: string, context: TemplateContext): string {
  return body.replace(PLACEHOLDER, (_match, scope: string, key: string) => {
    const value = lookup(context, scope.toLowerCase(), key.toLowerCase());
    return value === null || value === undefined ? "" : String(value);
  });
}

function lookup(context: TemplateContext, scope: string, key: string): unknown {
  if (scope === "ticket") return (context.ticket as Record<string, unknown>)[key];
  if (scope === "requester") {
    // Fall back to the address when a requester has no name.
    if (key === "name") return context.requester.name || context.requester.email;
    return (context.requester as Record<string, unknown>)[key];
  }
  if (scope === "custom") return context.custom[key];
  if (scope === "helpdesk") return (context.helpdesk as Record<string, unknown> | undefined)?.[key];
  // Empty on every other trigger, like any unknown placeholder.
  if (scope === "merge") return (context.merge as Record<string, unknown> | undefined)?.[key];
  return null;
}

/** The placeholders the builder lists under the message box. */
export const TEMPLATE_PLACEHOLDERS = [
  "{{ticket.number}}",
  "{{ticket.subject}}",
  "{{ticket.status}}",
  "{{ticket.priority}}",
  "{{requester.name}}",
  "{{requester.email}}",
  "{{helpdesk.name}}",
] as const;

/** Extra placeholders the builder lists for one trigger only. */
export const TRIGGER_PLACEHOLDERS: Partial<Record<string, readonly string[]>> = {
  "ticket.merged": ["{{merge.secondary_numbers}}", "{{merge.count}}"],
};
