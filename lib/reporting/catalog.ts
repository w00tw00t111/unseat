// Every reporting view, described once: what one row means, whether it's a
// fact or a dimension, its keys, and every column with its Postgres type and
// a plain-English meaning.
//
// Why a catalog: Power BI models bind to view and column names, so the views
// are a contract. This file is the written form of that contract. It feeds
// the column reference in docs/reporting-views.md, the starter Power BI model
// check, and (in v1.5) the OData feed's $metadata. Two tests keep it honest:
// - catalog.db.test.ts migrates a fresh database and checks every view here
//   against information_schema (names, order, types), so it can't drift
//   from db/migrations.
// - catalog-docs.test.ts checks that the column reference in the docs is
//   exactly what renderColumnReference() prints.
//
// When a migration adds a column to a view, add it here at the same place
// (the end), with a description. Never rename or remove a column.
//
// Pure data and string helpers: no database, no imports.

/** Postgres types used by the views, as information_schema shows them (timestamptz is short for "timestamp with time zone"). */
export type PgType = "uuid" | "text" | "integer" | "bigint" | "numeric" | "boolean" | "date" | "timestamptz" | "jsonb" | "text[]";

export type ReportingSchema = "reporting" | "reporting_pii";

export type CatalogColumn = {
  name: string;
  type: PgType;
  description: string;
};

export type CatalogView = {
  schema: ReportingSchema;
  name: string;
  /** Fact: things that happened (count and measure these). Dimension: things you slice by. Bridge: links two tables. */
  kind: "fact" | "dimension" | "bridge";
  /** What one row means. */
  grain: string;
  description: string;
  /** Column(s) that identify a row. */
  keys: string[];
  /**
   * Columns after these are generated at runtime, one per custom field
   * (lib/reporting/custom-view.ts). Only reporting.ticket_custom and its
   * reporting_pii twin have them.
   */
  dynamicColumnsAfter?: string;
  columns: CatalogColumn[];
};

const c = (name: string, type: PgType, description: string): CatalogColumn => ({ name, type, description });

// Columns that ticket_events shares between the default and the personal-data view.
function ticketEventColumns(hidden: boolean): CatalogColumn[] {
  const valueNote = hidden
    ? " Null when the value can be personal data (recipients, the AI summary, requester changes, fields marked Personal data)."
    : "";
  return [
    c("id", "uuid", "The event's id."),
    c("ticket_id", "uuid", "The ticket it happened on. Joins to tickets.id."),
    c("ticket_number", "integer", "The public ticket number (#123)."),
    c(
      "type",
      "text",
      "What happened: created, status_changed, assigned, field_changed, custom_field_changed, resolved, reopened, sla_breached, merged_into, and so on.",
    ),
    c("actor_type", "text", "Who did it: user, ai, workflow, system, api_key, mcp or wallboard."),
    c("actor_id", "text", "The id of the user or workflow that did it, when there is one."),
    c("field", "text", "For field changes, the field that changed (a custom field's key for custom_field_changed)."),
    c("old_value", "jsonb", `The value before the change, as JSON.${valueNote}`),
    c("new_value", "jsonb", `The value after the change, as JSON.${valueNote}`),
    c(
      "meta",
      "jsonb",
      hidden
        ? "Extra details as JSON, for example meta.target on SLA events. Only structural keys (ids, numbers, states, targets, token counts); keys that can hold free text, an address or a name are dropped."
        : "Extra details as JSON, for example meta.target on SLA events. Every key, including addresses and names.",
    ),
    c("created_at", "timestamptz", "When it happened (UTC)."),
    c(
      "actor_name",
      "text",
      hidden
        ? "The agent's or admin's name when a person did it, the workflow's name when a workflow did it, otherwise null."
        : "The person's name when a user did it (requesters too), the workflow's name when a workflow did it, otherwise null.",
    ),
    c("created_date_local", "date", "The date it happened, in the organisation's time zone (Settings, General)."),
    c("old_value_text", "text", `old_value as plain text, easier to use in Power BI.${valueNote}`),
    c("new_value_text", "text", `new_value as plain text, easier to use in Power BI.${valueNote}`),
  ];
}

function customFieldsFlatColumns(): CatalogColumn[] {
  return [
    c("ticket_id", "uuid", "The ticket. Joins to tickets.id."),
    c("ticket_number", "integer", "The public ticket number (#123)."),
    c("field_key", "text", "The custom field's key (never changes)."),
    c("field_label", "text", "The custom field's current label."),
    c("field_type", "text", "text, paragraph, number, decimal, checkbox, date, dropdown, multiselect, url or agent."),
    c("value_text", "text", "The stored value as text. A multi-select gives one row per chosen value."),
    c("value_label", "text", "The option's label for dropdowns and multi-selects, otherwise the same as value_text."),
  ];
}

function ticketCustomColumns(): CatalogColumn[] {
  return [
    c("ticket_id", "uuid", "The ticket. Joins to tickets.id (one to one)."),
    c("ticket_number", "integer", "The public ticket number (#123)."),
  ];
}

export const CATALOG: CatalogView[] = [
  // -------------------------------------------------------------------------
  // reporting: safe by default, no personal data
  // -------------------------------------------------------------------------
  {
    schema: "reporting",
    name: "tickets",
    kind: "fact",
    grain: "One row per ticket.",
    description:
      "Every ticket with its built-in fields, key times, SLA state and reply counts. No requester names or addresses, no AI summary, no custom field values (those are in ticket_custom and custom_fields_flat).",
    keys: ["id"],
    columns: [
      c("id", "uuid", "The ticket's internal id."),
      c("number", "integer", "The public ticket number (#123)."),
      c("subject", "text", "The subject line. Empty for confidential tickets, whose subject often names a person (reporting_pii.tickets has it)."),
      c("status", "text", "new, open, pending, resolved or closed."),
      c("priority", "text", "low, normal, high or urgent."),
      c("category", "text", "The category, if set."),
      c("channel", "text", "Where the ticket came from: email, teams or slack."),
      c("tags", "text[]", "Tags as a Postgres array (good for Metabase and SQL)."),
      c("tags_text", "text", "The same tags joined with \"; \" (use this one in Power BI)."),
      c("requester_id", "uuid", "Who asked, as an id only. Names and addresses are in reporting_pii.requesters."),
      c("requester_domain", "text", "The part of the requester's address after the @, lowercased. Lets you group by client company."),
      c("assignee_id", "uuid", "The assigned agent. Null means unassigned. Joins to agents.user_id."),
      c("assignee_name", "text", "The assigned agent's name."),
      c("team_id", "uuid", "The department the ticket belongs to. Joins to teams.id."),
      c("team_name", "text", "The department's name."),
      c("ai_state", "text", "The AI's progress: none, pending, running, done, failed or skipped."),
      c("resolved_by", "text", "Who resolved it: agent, ai, or null."),
      c("created_at", "timestamptz", "When the ticket was created (UTC)."),
      c("updated_at", "timestamptz", "When anything on the ticket last changed (UTC)."),
      c("first_response_at", "timestamptz", "The first public reply to the requester by an agent or the AI (UTC)."),
      c("resolved_at", "timestamptz", "The latest time it was resolved (UTC)."),
      c("created_date_local", "date", "The creation date in the organisation's time zone (Settings, General). Join the dates table here."),
      c("resolved_date_local", "date", "The resolved date in the organisation's time zone."),
      c("first_response_seconds", "bigint", "Seconds from creation to the first response."),
      c("resolution_seconds", "bigint", "Seconds from creation to the latest resolve."),
      c("is_open", "boolean", "True when the status is new, open or pending."),
      c("sla_policy_id", "uuid", "The SLA policy applied to the ticket. Joins to sla_policies.id."),
      c("first_response_due_at", "timestamptz", "When the first response is due, for the current cycle."),
      c("resolution_due_at", "timestamptz", "When the resolution is due, for the current cycle."),
      c("first_response_warn_at", "timestamptz", "When the first response warning fires."),
      c("resolution_warn_at", "timestamptz", "When the resolution warning fires."),
      c("first_response_breached", "boolean", "True when the first response target was missed."),
      c("resolution_breached", "boolean", "True when the resolution target was missed."),
      c("sla_paused_seconds", "integer", "Total seconds the SLA clock has been paused (for example while pending)."),
      c("sla_paused_at", "timestamptz", "Set while the SLA clock is paused right now."),
      c("reopen_count", "integer", "How many times the ticket was reopened."),
      c("agent_public_replies", "integer", "How many public replies agents wrote to the requester. A count only, no text."),
      c("ai_public_replies", "integer", "How many public replies the AI sent to the requester."),
      c(
        "ai_resolved",
        "boolean",
        "True when resolved_by is ai and no agent replied publicly: the Reports page's \"Resolved by AI\". Check the status is resolved or closed too.",
      ),
      c("merged_into_id", "uuid", "For a duplicate merged into another ticket: that ticket's id."),
      c("merged_into_number", "integer", "For a merged ticket: the number of the ticket it was merged into."),
      c("merged_at", "timestamptz", "When it was merged."),
      c("is_merged", "boolean", "True for a duplicate merged into another ticket. The Reports page leaves these out."),
      c("created_via", "text", "How the ticket came to exist: email, agent, api, split, clone, runbook or intake_form."),
      c("is_runbook_task", "boolean", "True for an HR runbook's task ticket (an internal step). The Reports page leaves these out."),
      c("runbook_id", "uuid", "The HR runbook the ticket belongs to (the runbook ticket or one of its tasks)."),
      c("due_at", "timestamptz", "A task's own due time, if set."),
      c("confidential", "boolean", "True for a confidential ticket (shown in the app only to its assignee, collaborators and admins)."),
      c("first_response_date_local", "date", "The first response date in the organisation's time zone."),
      c("first_response_due_date_local", "date", "The first response due date in the organisation's time zone."),
      c("resolution_due_date_local", "date", "The resolution due date in the organisation's time zone."),
    ],
  },
  {
    schema: "reporting",
    name: "ticket_events",
    kind: "fact",
    grain: "One row per change to a ticket.",
    description:
      "The full history of every ticket, in the order it happened. Values that can be personal data are null here; reporting_pii.ticket_events has them.",
    keys: ["id"],
    columns: ticketEventColumns(true),
  },
  {
    schema: "reporting",
    name: "sla_results",
    kind: "fact",
    grain: "Two rows per ticket: one for the first response target, one for the resolution target (current cycle).",
    description:
      "Whether each SLA target was met, missed, is still running or is paused. History across reopens is in ticket_events (sla_applied, sla_met, sla_breached ...).",
    keys: ["ticket_id", "target"],
    columns: [
      c("ticket_id", "uuid", "The ticket. Joins to tickets.id."),
      c("ticket_number", "integer", "The public ticket number (#123)."),
      c("sla_policy_id", "uuid", "The SLA policy. Joins to sla_policies.id."),
      c("target", "text", "first_response or resolution."),
      c("due_at", "timestamptz", "When the target is due. Null when the ticket has no target."),
      c("warn_at", "timestamptz", "When the warning fires."),
      c("achieved_at", "timestamptz", "When the target was reached: the first response, or the latest resolve."),
      c("breached", "boolean", "True when the target was missed."),
      c("state", "text", "no_target, met, breached, paused or running."),
      c("seconds_to_spare", "bigint", "Seconds between the due time and the response (or now, if not reached yet). Negative when late."),
    ],
  },
  {
    schema: "reporting",
    name: "ai_runs",
    kind: "fact",
    grain: "One row per AI step on a ticket.",
    description: "What the AI did, how long it took, the tokens it used and what it cost. Never the prompt, the output or errors.",
    keys: ["id"],
    columns: [
      c("id", "uuid", "The run's id."),
      c("ticket_id", "uuid", "The ticket. Joins to tickets.id."),
      c("step", "text", "The step: triage, summarize, kb_search, reply, draft or related."),
      c("provider", "text", "openai or anthropic."),
      c("model", "text", "The model's name."),
      c("input_tokens", "integer", "Tokens sent to the model."),
      c("output_tokens", "integer", "Tokens the model returned."),
      c("latency_ms", "integer", "How long the step took, in milliseconds."),
      c("status", "text", "ok, error or skipped."),
      c("created_at", "timestamptz", "When the step ran (UTC)."),
      c("cost_usd", "numeric", "Tokens times the model's price per million tokens, in US dollars. Null when the model has no price."),
      c("created_date_local", "date", "The date the step ran, in the organisation's time zone."),
    ],
  },
  {
    schema: "reporting",
    name: "kb_citations",
    kind: "fact",
    grain: "One row per knowledge base article cited by an AI answer.",
    description: "Which articles the AI used. Join to tickets.ai_resolved to see which articles actually close tickets.",
    keys: ["ai_run_id", "article_id"],
    columns: [
      c("ai_run_id", "uuid", "The AI reply step that cited the article. Joins to ai_runs.id."),
      c("ticket_id", "uuid", "The ticket. Joins to tickets.id."),
      c("article_id", "uuid", "The article. Joins to kb_articles.id."),
      c("decision", "text", "What the AI decided: answer or handoff."),
      c("confidence", "numeric", "The AI's confidence, from 0 to 1."),
      c("created_at", "timestamptz", "When the AI answered (UTC)."),
      c("created_date_local", "date", "The date the AI answered, in the organisation's time zone."),
    ],
  },
  {
    schema: "reporting",
    name: "ticket_links",
    kind: "fact",
    grain: "One row per link between two tickets.",
    description:
      "Read a row as \"source type target\", for example \"#102 duplicate_of #100\". Links are never deleted; removed_at is set instead.",
    keys: ["id"],
    columns: [
      c("id", "uuid", "The link's id."),
      c("source_id", "uuid", "The ticket the link starts from."),
      c("source_number", "integer", "Its number."),
      c("target_id", "uuid", "The ticket the link points to."),
      c("target_number", "integer", "Its number."),
      c("type", "text", "parent_of, merged_into, split_from, cloned_from, duplicate_of or related."),
      c("created_by_type", "text", "Who made the link (the same values as actor_type)."),
      c("created_at", "timestamptz", "When the link was made (UTC)."),
      c("removed_at", "timestamptz", "When the link was removed, or null."),
    ],
  },
  {
    schema: "reporting",
    name: "ticket_merges",
    kind: "fact",
    grain: "One row per merge.",
    description: "Duplicates combined into another ticket. The addresses a merge added to the reply list are left out on purpose.",
    keys: ["id"],
    columns: [
      c("id", "uuid", "The merge's id."),
      c("primary_id", "uuid", "The ticket that was kept."),
      c("secondary_id", "uuid", "The ticket merged into it."),
      c("actor_type", "text", "Who merged them."),
      c("from_ai_suggestion", "boolean", "True when the merge came from an approved AI suggestion."),
      c("moved_message_count", "integer", "How many messages moved to the kept ticket."),
      c("created_at", "timestamptz", "When the merge happened (UTC)."),
      c("unmerged_at", "timestamptz", "When the merge was undone, or null."),
    ],
  },
  {
    schema: "reporting",
    name: "ticket_custom",
    kind: "dimension",
    grain: "One row per ticket.",
    description:
      "One typed column per custom field, named cf_<key> (plus cf_<key>_label for dropdowns and cf_<key>_name for agent fields). New fields add columns at the end. A field marked Personal data keeps its column here but is always null.",
    keys: ["ticket_id"],
    dynamicColumnsAfter: "ticket_number",
    columns: ticketCustomColumns(),
  },
  {
    schema: "reporting",
    name: "custom_fields_flat",
    kind: "bridge",
    grain: "One row per ticket per custom field value (a multi-select gives one row per chosen value).",
    description:
      "The same custom field values as ticket_custom, as rows instead of columns. Best for slicing by a multi-select field. Fields marked Personal data are left out.",
    keys: ["ticket_id", "field_key", "value_text"],
    columns: customFieldsFlatColumns(),
  },
  {
    schema: "reporting",
    name: "agents",
    kind: "dimension",
    grain: "One row per agent or admin.",
    description: "The people who work tickets. No email addresses.",
    keys: ["user_id"],
    columns: [
      c("user_id", "uuid", "The user's id. Joins to tickets.assignee_id."),
      c("name", "text", "Their name."),
      c("role", "text", "agent or admin."),
      c("created_at", "timestamptz", "When they were added (UTC)."),
    ],
  },
  {
    schema: "reporting",
    name: "teams",
    kind: "dimension",
    grain: "One row per department.",
    description: "Departments (called teams in the database), with their parent department.",
    keys: ["id"],
    columns: [
      c("id", "uuid", "The department's id. Joins to tickets.team_id."),
      c("name", "text", "Its name."),
      c("parent_id", "uuid", "The department above it, or null at the top."),
      c("parent_name", "text", "The parent department's name."),
      c("is_default", "boolean", "True for the department new tickets go to by default."),
      c("archived_at", "timestamptz", "When it was archived, or null."),
      c("position", "integer", "Its order in lists."),
    ],
  },
  {
    schema: "reporting",
    name: "team_members",
    kind: "bridge",
    grain: "One row per person per department.",
    description: "Who belongs to which department.",
    keys: ["team_id", "user_id"],
    columns: [
      c("team_id", "uuid", "The department. Joins to teams.id."),
      c("user_id", "uuid", "The agent. Joins to agents.user_id."),
      c("role", "text", "member or lead."),
    ],
  },
  {
    schema: "reporting",
    name: "sla_policies",
    kind: "dimension",
    grain: "One row per SLA policy.",
    description: "SLA policies with their business calendar.",
    keys: ["id"],
    columns: [
      c("id", "uuid", "The policy's id. Joins to tickets.sla_policy_id."),
      c("name", "text", "Its name."),
      c("enabled", "boolean", "True when it's on."),
      c("is_default", "boolean", "True for the default policy."),
      c("position", "integer", "Its order: the first policy that matches a ticket wins."),
      c("calendar_id", "uuid", "The business calendar its clock follows."),
      c("calendar_name", "text", "The calendar's name."),
      c("calendar_timezone", "text", "The calendar's time zone."),
      c("targets", "jsonb", "The targets per priority, as JSON."),
    ],
  },
  {
    schema: "reporting",
    name: "kb_articles",
    kind: "dimension",
    grain: "One row per knowledge base article.",
    description: "Article titles and sizes. Not the article text.",
    keys: ["id"],
    columns: [
      c("id", "uuid", "The article's id. Joins to kb_citations.article_id."),
      c("title", "text", "Its title."),
      c("published", "boolean", "True when it's published (the AI only uses published articles)."),
      c("author_id", "uuid", "Who wrote it. Joins to agents.user_id."),
      c("created_at", "timestamptz", "When it was written (UTC)."),
      c("updated_at", "timestamptz", "When it last changed (UTC)."),
      c("word_count", "integer", "How many words it has."),
    ],
  },
  {
    schema: "reporting",
    name: "custom_field_definitions",
    kind: "dimension",
    grain: "One row per ticket custom field.",
    description: "Every ticket custom field, including archived ones, and the column it has in ticket_custom.",
    keys: ["key"],
    columns: [
      c("key", "text", "The field's key (never changes)."),
      c("label", "text", "Its current label."),
      c("type", "text", "text, paragraph, number, decimal, checkbox, date, dropdown, multiselect, url or agent."),
      c("column_name", "text", "Its column in ticket_custom (cf_<key>)."),
      c("depends_on", "text", "For a dependent dropdown, the key of the field it depends on."),
      c("position", "integer", "Its order on the ticket."),
      c("archived", "boolean", "True when archived. Archived fields keep their column."),
      c("visible_to_requester", "boolean", "True when requesters can see it."),
      c("ai_fillable", "boolean", "True when the AI may fill it in."),
      c("sensitive", "boolean", "True when marked Personal data: its values are only in reporting_pii."),
    ],
  },
  {
    schema: "reporting",
    name: "custom_field_options",
    kind: "dimension",
    grain: "One row per option of a dropdown or multi-select field.",
    description: "Option values and their labels, in order.",
    keys: ["field_key", "value"],
    columns: [
      c("field_key", "text", "The field's key."),
      c("value", "text", "The stored value (never changes)."),
      c("label", "text", "The label people see."),
      c("parent", "text", "For a dependent dropdown, the parent option's value this option belongs to."),
      c("sort", "integer", "Its order in the list, from 1."),
    ],
  },
  {
    schema: "reporting",
    name: "ai_model_prices",
    kind: "dimension",
    grain: "One row per AI model with a price.",
    description: "The price per million tokens used for ai_runs.cost_usd (Settings, AI).",
    keys: ["model"],
    columns: [
      c("model", "text", "The model's name. Joins to ai_runs.model."),
      c("input_per_million", "numeric", "US dollars per million input tokens."),
      c("output_per_million", "numeric", "US dollars per million output tokens."),
      c("updated_at", "timestamptz", "When the price last changed (UTC)."),
    ],
  },
  {
    schema: "reporting",
    name: "dates",
    kind: "dimension",
    grain: "One row per day, from the first ticket's date to a year after today.",
    description: "A date table. Mark it as the date table in Power BI and join it to tickets.created_date_local.",
    keys: ["date"],
    columns: [
      c("date", "date", "The day."),
      c("year", "integer", "The year."),
      c("quarter", "integer", "The quarter, 1 to 4."),
      c("month", "integer", "The month, 1 to 12."),
      c("month_name", "text", "The month's name (January ...)."),
      c("iso_year", "integer", "The ISO week-numbering year."),
      c("iso_week", "integer", "The ISO week number."),
      c("day_of_week", "integer", "1 (Monday) to 7 (Sunday)."),
      c("day_name", "text", "The day's name (Monday ...)."),
      c("is_weekend", "boolean", "True on Saturday and Sunday."),
    ],
  },
  {
    schema: "reporting",
    name: "install",
    kind: "dimension",
    grain: "One row about this Unseat install.",
    description: "Which install the data comes from. MSPs add install_id as a column when they combine several clients in one model.",
    keys: ["install_id"],
    columns: [
      c("install_id", "uuid", "A random id created once per install. Use it as the client key."),
      c("org_name", "text", "The organisation's name (Settings, General)."),
      c("timezone", "text", "The organisation's time zone. Every *_date_local column uses it. UTC if not set."),
      c("unseat_version", "text", "The Unseat version, when recorded."),
      c("generated_at", "timestamptz", "The time the row was read (now)."),
    ],
  },

  // -------------------------------------------------------------------------
  // reporting_pii: personal data, readable only after an admin shares it
  // -------------------------------------------------------------------------
  {
    schema: "reporting_pii",
    name: "tickets",
    kind: "dimension",
    grain: "One row per ticket.",
    description: "The personal data that left reporting.tickets: the AI summary, the requester's name and address, and the subject of confidential tickets.",
    keys: ["ticket_id"],
    columns: [
      c("ticket_id", "uuid", "The ticket. Joins to reporting.tickets.id (one to one)."),
      c("summary", "text", "The AI's summary of the ticket (written from the email text)."),
      c("requester_name", "text", "The requester's name."),
      c("requester_email", "text", "The requester's email address."),
      c("subject", "text", "The subject line, including confidential tickets' subjects, which reporting.tickets leaves empty."),
    ],
  },
  {
    schema: "reporting_pii",
    name: "requesters",
    kind: "dimension",
    grain: "One row per user (requesters, agents and admins).",
    description: "Names and email addresses of everyone.",
    keys: ["user_id"],
    columns: [
      c("user_id", "uuid", "The user's id. Joins to reporting.tickets.requester_id."),
      c("name", "text", "Their name."),
      c("email", "text", "Their email address."),
      c("role", "text", "requester, agent or admin."),
      c("created_at", "timestamptz", "When they were added (UTC)."),
    ],
  },
  {
    schema: "reporting_pii",
    name: "messages",
    kind: "fact",
    grain: "One row per message on a ticket.",
    description:
      "Message text, without HTML, headers or addresses. Can be large: filter by date in Power Query before loading it into an Import model.",
    keys: ["id"],
    columns: [
      c("id", "uuid", "The message's id."),
      c("ticket_id", "uuid", "The ticket. Joins to reporting.tickets.id."),
      c("direction", "text", "in (to the helpdesk) or out (to the requester)."),
      c("visibility", "text", "public or internal (an internal note)."),
      c("author_type", "text", "requester, agent, ai or system."),
      c("author_id", "uuid", "The user who wrote it, when there is one."),
      c("channel", "text", "email, teams or slack."),
      c("body_text", "text", "The message as plain text."),
      c("created_at", "timestamptz", "When it was written (UTC)."),
    ],
  },
  {
    schema: "reporting_pii",
    name: "ticket_events",
    kind: "fact",
    grain: "One row per change to a ticket.",
    description: "The full history, including the values reporting.ticket_events hides.",
    keys: ["id"],
    columns: ticketEventColumns(false),
  },
  {
    schema: "reporting_pii",
    name: "ticket_custom",
    kind: "dimension",
    grain: "One row per ticket.",
    description: "The same columns as reporting.ticket_custom, with real values for fields marked Personal data.",
    keys: ["ticket_id"],
    dynamicColumnsAfter: "ticket_number",
    columns: ticketCustomColumns(),
  },
  {
    schema: "reporting_pii",
    name: "custom_fields_flat",
    kind: "bridge",
    grain: "One row per ticket per value of a field marked Personal data.",
    description: "The rows reporting.custom_fields_flat leaves out.",
    keys: ["ticket_id", "field_key", "value_text"],
    columns: customFieldsFlatColumns(),
  },
];

/** "reporting.tickets" style name. */
export const qualifiedName = (v: Pick<CatalogView, "schema" | "name">) => `${v.schema}.${v.name}`;

/** Look a view up by its qualified name ("reporting.tickets"). */
export function catalogView(name: string): CatalogView | undefined {
  return CATALOG.find((v) => qualifiedName(v) === name);
}

const KIND_LABEL: Record<CatalogView["kind"], string> = { fact: "Fact", dimension: "Dimension", bridge: "Bridge" };

/** Markdown table cells can't hold a raw pipe. */
const cell = (text: string) => text.replace(/\|/g, "\\|");

/**
 * The column reference section of docs/reporting-views.md, as Markdown.
 * catalog-docs.test.ts checks the doc matches this exactly.
 */
export function renderColumnReference(): string {
  const out: string[] = [];
  for (const schema of ["reporting", "reporting_pii"] as const) {
    out.push(
      schema === "reporting"
        ? "### Default views (`reporting`)"
        : "### Personal data views (`reporting_pii`, only after an admin shares personal data)",
    );
    out.push("");
    for (const v of CATALOG.filter((x) => x.schema === schema)) {
      out.push(`#### \`${qualifiedName(v)}\``);
      out.push("");
      out.push(`${KIND_LABEL[v.kind]}. ${v.grain} ${v.description}`);
      out.push("");
      out.push(`Key: ${v.keys.map((k) => `\`${k}\``).join(" + ")}.`);
      out.push("");
      out.push("| Column | Type | Meaning |");
      out.push("| --- | --- | --- |");
      for (const col of v.columns) out.push(`| \`${col.name}\` | ${cell(col.type)} | ${cell(col.description)} |`);
      if (v.dynamicColumnsAfter) out.push("| `cf_<key>` ... | depends on the field | One or two columns per custom field, see \"Custom fields\" above |");
      out.push("");
    }
  }
  return out.join("\n").trimEnd() + "\n";
}
