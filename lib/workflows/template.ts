// Placeholders in workflow notes and reply templates:
//   "Hi {{requester.name}}, we got ticket #{{ticket.number}} about {{ticket.subject}}."
//   "Device: {{custom.device_type}}"
//   "Thanks for contacting {{helpdesk.name}}."
//   "Merged {{merge.count}} duplicates: {{merge.secondary_numbers}}." (ticket.merged only)
//   "Hi {{requester.first_name | "there"}}," (the quoted text is used when there's no value)
//   "Thanks, {{agent.first_name}}" (canned responses: the agent inserting it)
//
// Unknown placeholders become empty text, never an error, so a renamed or
// archived field can't stop a workflow. Workflow values are inserted as plain
// text (replies are sent as text email); canned responses, which are HTML,
// pass an escape function so a value is never read as markup.

export type TemplateContext = {
  ticket: { number: number; subject: string; status: string; priority: string; category: string | null };
  requester: { name: string | null; email: string };
  /** The helpdesk name from Settings (branding, else the organisation). Optional for old callers. */
  helpdesk?: { name: string };
  /** Custom values already formatted for people (option labels, "Yes"/"No"). */
  custom: Record<string, string>;
  /** Canned responses only: the person inserting it. Workflows have no agent. */
  agent?: { name: string; first_name: string; email: string };
  /** Only on the ticket.merged trigger: the tickets this merge brought in. */
  merge?: { secondary_numbers: string; count: number };
};

/** The merge placeholders' values: "#102, #103" and 2. */
export function mergeTemplateValues(secondaryNumbers: readonly number[]): NonNullable<TemplateContext["merge"]> {
  return { secondary_numbers: secondaryNumbers.map((n) => `#${n}`).join(", "), count: secondaryNumbers.length };
}

// {{scope.key}}, optionally followed by | "fallback" (single or double
// quotes; &quot; too, since saved HTML may encode the quotes).
const PLACEHOLDER = /\{\{\s*([a-z_]+)\.([a-z0-9_]+)\s*(?:\|\s*(?:"([^"]*)"|'([^']*)'|&quot;(.*?)&quot;|&#39;(.*?)&#39;)\s*)?\}\}/gi;

export type RenderOptions = {
  /** Turns each value into the output's form, e.g. HTML-escaping. Plain text by default. */
  escape?: (value: string) => string;
  /** Called with "requester.first_name" when a placeholder has no value and no fallback. */
  onMissing?: (placeholder: string) => void;
};

export function renderTemplate(body: string, context: TemplateContext, options: RenderOptions = {}): string {
  const escape = options.escape ?? ((value: string) => value);
  return body.replace(PLACEHOLDER, (_match, scope: string, key: string, ...rest: unknown[]) => {
    const value = lookup(context, scope.toLowerCase(), key.toLowerCase());
    if (value !== null && value !== undefined && String(value) !== "") return escape(String(value));
    // The fallback was written by staff, already in the output's form.
    const fallback = rest.slice(0, 4).find((f): f is string => typeof f === "string");
    if (fallback !== undefined) return fallback;
    options.onMissing?.(`${scope.toLowerCase()}.${key.toLowerCase()}`);
    return "";
  });
}

function lookup(context: TemplateContext, scope: string, key: string): unknown {
  if (scope === "ticket") return (context.ticket as Record<string, unknown>)[key];
  if (scope === "requester") {
    // Fall back to the address when a requester has no name.
    if (key === "name") return context.requester.name || context.requester.email;
    // No name means no first name: "Hi jo.smith@…" reads worse than a fallback.
    if (key === "first_name") return context.requester.name?.trim().split(/\s+/)[0] || null;
    return (context.requester as Record<string, unknown>)[key];
  }
  if (scope === "custom") return context.custom[key];
  if (scope === "agent") return (context.agent as Record<string, unknown> | undefined)?.[key];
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

/** What the canned response editor offers: the above, plus the agent and first names. */
export const CANNED_PLACEHOLDERS = [
  "{{requester.first_name}}",
  ...TEMPLATE_PLACEHOLDERS,
  "{{agent.name}}",
  "{{agent.first_name}}",
] as const;

/** Extra placeholders the builder lists for one trigger only. */
export const TRIGGER_PLACEHOLDERS: Partial<Record<string, readonly string[]>> = {
  "ticket.merged": ["{{merge.secondary_numbers}}", "{{merge.count}}"],
};
