// What the template editor offers: departments, people, and the fields a
// step's conditions can test. Read on the server, passed to the editor.

import "server-only";
import type { Actor } from "@/lib/auth/actor";
import { RUNBOOK_TASK_FIELDS } from "@/lib/runbooks/plan";
import * as teams from "@/lib/services/teams";
import * as users from "@/lib/services/users";
import type { FieldInfo } from "@/lib/workflows/conditions";

export type EditorOptions = {
  departments: { id: string; label: string; depth: number }[];
  people: { id: string; name: string; email: string }[];
  fields: FieldInfo[];
};

export async function editorOptions(actor: Actor): Promise<EditorOptions> {
  const [departments, people] = await Promise.all([teams.listTeams(actor), users.listAssignable(actor)]);
  return {
    departments: departments.filter((d) => !d.archived).map((d) => ({ id: d.id, label: d.label, depth: d.depth })),
    people,
    fields: Object.values(RUNBOOK_TASK_FIELDS),
  };
}
