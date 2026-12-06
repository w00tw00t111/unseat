-- A shared view of open, unassigned tickets in the viewer's own departments
-- (and their sub-departments). {"$myTeams": true} resolves for whoever is
-- looking, so one shared view works for every agent. Fixed id and "if
-- missing": safe on existing installs, and a deleted view stays deleted.
INSERT INTO "ticket_views" ("id", "name", "visibility", "created_by", "conditions", "sort", "position") VALUES
  ('00000000-0000-4000-8000-00000000a005', 'My departments'' unassigned', 'shared', NULL, '{"all":[{"field":"status","op":"in","value":["new","open","pending"]},{"field":"team","op":"in","value":[{"$myTeams":true}]},{"field":"assignee","op":"is_empty"}]}', '{}', 4)
ON CONFLICT ("id") DO NOTHING;
