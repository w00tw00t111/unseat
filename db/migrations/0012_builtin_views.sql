-- The four built-in shared views every install starts with. Fixed ids and
-- "on conflict do nothing" make this safe to run on installs that already
-- exist, and a built-in an admin deleted stays deleted (it never re-runs).
-- Conditions use the workflow condition format; {"$me": true} means
-- whoever is looking.
INSERT INTO "ticket_views" ("id", "name", "visibility", "created_by", "conditions", "sort", "position") VALUES
  ('00000000-0000-4000-8000-00000000a001', 'All open', 'shared', NULL, '{"all":[{"field":"status","op":"in","value":["new","open","pending"]}]}', '{}', 0),
  ('00000000-0000-4000-8000-00000000a002', 'My open tickets', 'shared', NULL, '{"all":[{"field":"status","op":"in","value":["new","open","pending"]},{"field":"assignee","op":"eq","value":{"$me":true}}]}', '{}', 1),
  ('00000000-0000-4000-8000-00000000a003', 'Unassigned', 'shared', NULL, '{"all":[{"field":"status","op":"in","value":["new","open","pending"]},{"field":"assignee","op":"is_empty"}]}', '{}', 2),
  ('00000000-0000-4000-8000-00000000a004', 'Breaching soon', 'shared', NULL, '{"all":[{"field":"sla_status","op":"eq","value":"breaching_soon"}]}', '{}', 3)
ON CONFLICT ("id") DO NOTHING;
