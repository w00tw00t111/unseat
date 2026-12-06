// Human names for field types and flags, shared by the settings screens.

import type { FieldDefinitionDto } from "@/lib/services/fields";

export { defaultSensitive } from "@/lib/fields/sensitive";

export const TYPE_LABEL: Record<FieldDefinitionDto["type"], string> = {
  text: "Short text",
  paragraph: "Paragraph",
  number: "Whole number",
  decimal: "Decimal number",
  checkbox: "Checkbox",
  date: "Date",
  dropdown: "Dropdown",
  multiselect: "Multi-select",
  url: "Link",
  agent: "Agent",
};

export const OPTION_TYPES: ReadonlySet<string> = new Set(["dropdown", "multiselect"]);

export type FlagKey = "requiredToResolve" | "requiredForAgents" | "visibleToRequester" | "editableByRequester" | "aiFillable" | "sensitive";

export const FLAGS: { key: FlagKey; label: string; hint: string; short: string }[] = [
  { key: "aiFillable", label: "AI can fill", hint: "The AI sets this from the email when it's sure.", short: "AI fills" },
  { key: "requiredToResolve", label: "Required to resolve", hint: "A ticket can't be resolved while this is empty.", short: "Needed to resolve" },
  { key: "requiredForAgents", label: "Agents must fill", hint: "Shown as required in the ticket view.", short: "Required" },
  { key: "visibleToRequester", label: "Visible to requester", hint: "Can be shown in emails to the requester.", short: "Requester sees" },
  { key: "editableByRequester", label: "Requester can edit", hint: "Saved for the requester portal (later). Turns on visibility.", short: "Requester edits" },
  {
    key: "sensitive",
    label: "Personal data",
    hint: "Hidden from Power BI and other reporting tools unless an admin shares personal data.",
    short: "Personal",
  },
];
