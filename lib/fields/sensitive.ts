// Which new fields start as "Personal data" (hidden from reporting tools
// unless an admin shares personal data). Shared by the fields service and the
// field dialog so both agree. Admins can change the flag on any field.

import type { FIELD_TYPES } from "@/lib/db/schema/enums";

/** Paragraphs hold free text from people, so they start as personal data. */
export function defaultSensitive(type: (typeof FIELD_TYPES)[number]): boolean {
  return type === "paragraph";
}
