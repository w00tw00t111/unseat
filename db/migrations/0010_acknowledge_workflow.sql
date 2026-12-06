-- "We got your message" is a workflow, on by default, instead of code in
-- email intake, so admins can reword it, add conditions or turn it off in
-- Settings -> Workflows. It goes first so other rules can't stop it.
-- Fixed id and "on conflict do nothing": safe on installs that already
-- exist, and a rule an admin deleted stays deleted (this never re-runs).
-- Loop protection (no-reply senders, our own address, 3 an hour per sender)
-- applies to every workflow reply, in lib/workflows/actions.ts.
INSERT INTO "workflows" ("id", "name", "enabled", "trigger", "conditions", "actions", "position", "stop_processing")
SELECT
  '00000000-0000-4000-8000-00000000b001',
  'Acknowledge new requests',
  true,
  'ticket.created',
  '{"all":[]}'::jsonb,
  jsonb_build_array(jsonb_build_object(
    'type', 'send_reply_template',
    'body', E'Thanks for contacting {{helpdesk.name}}. We received your request and opened ticket #{{ticket.number}}.\n\nReply to this email to add more details. Please keep the ticket number in the subject.'
  )),
  coalesce((SELECT min("position") FROM "workflows"), 0) - 1,
  false
ON CONFLICT ("id") DO NOTHING;
