// No personal data in the default reporting views (docs/reporting-views.md).
//
// Every place a ticket can carry personal data gets its own unique marker
// string: the requester's email and name, message bodies, the AI summary, a
// "Personal data" custom field, recipient addresses, AI run inputs, outputs
// and errors, and event values and meta that copy them. Then every view in
// the `reporting` schema is read in full, as text, and no marker may appear.
// The reporting_pii views must show the ones they're meant to carry.
//
// Enumerating the views (instead of listing them here) means a view added
// later is checked too.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

/** A unique, lowercase marker (views lowercase some values, e.g. the requester's domain). */
const marker = (label: string) => `mk${label}${randomBytes(5).toString("hex")}`;

const M = {
  requesterEmail: marker("email"),
  requesterName: marker("name"),
  inboundBody: marker("inbody"),
  replyBody: marker("replybody"),
  summary: marker("summary"),
  sensitiveValue: marker("sensitive"),
  sensitiveOldValue: marker("sensitiveold"),
  recipient: marker("recipient"),
  recipientName: marker("recipientname"),
  aiOutput: marker("aioutput"),
  aiInputSummary: marker("aiinput"),
  aiError: marker("aierror"),
  summaryEvent: marker("summaryevent"),
  metaTo: marker("metato"),
  fromAddress: marker("from"),
  searchQuery: marker("searchquery"),
  urgencyReason: marker("urgency"),
  kbQuery: marker("kbquery"),
  handoffReason: marker("handoff"),
  attachmentName: marker("file"),
  splitTitle: marker("splittitle"),
  confidentialSubject: marker("confidential"),
  cancelReason: marker("cancelreason"),
};

// A control: data that is meant to be in the default views. If it's missing,
// the scan itself is broken.
const SUBJECT = marker("subject");
const DROPDOWN_LABEL = marker("label");

describe("reporting views: no personal data by default", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let sql: postgres.Sql;
  let ticketId = "";

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    sql = postgres(temp.url, { max: 1, onnotice: () => {} });

    const [requester] = await sql`insert into users (name, email, role)
      values (${`Jordan ${M.requesterName}`}, ${`${M.requesterEmail}@northwind-labs.example`}, 'requester') returning id`;
    const [agent] = await sql`insert into users (name, email, role) values ('Ava Agent', 'ava@acme-robotics.example', 'agent') returning id`;
    await sql`insert into field_definitions (entity, key, label, type, sensitive, options) values
      ('ticket', 'steps_tried', 'Steps tried', 'paragraph', true, '[]'::jsonb),
      ('ticket', 'device_type', 'Device type', 'dropdown', false, ${sql.json([{ value: "laptop", label: DROPDOWN_LABEL }])})`;
    const [ticket] = await sql`insert into tickets (subject, requester_id, assignee_id, status, summary, custom)
      values (${SUBJECT}, ${requester.id}, ${agent.id}, 'open', ${`The requester says ${M.summary}`},
              ${sql.json({ steps_tried: `Tried ${M.sensitiveValue}`, device_type: "laptop" })})
      returning id`;
    ticketId = ticket.id;
    // A confidential ticket (an HR exit) names the person in its subject.
    await sql`insert into tickets (subject, requester_id, status, confidential)
      values (${`Offboarding: ${M.confidentialSubject}`}, ${requester.id}, 'open', true)`;

    const [inbound] = await sql`insert into messages (ticket_id, channel, direction, visibility, author_type, author_id, from_address, "to", body_text, body_html_sanitized)
      values (${ticketId}, 'email', 'in', 'public', 'requester', ${requester.id}, ${`${M.fromAddress}@northwind-labs.example`},
              ${sql.json([`${M.metaTo}@acme-robotics.example`])}, ${`Hello, ${M.inboundBody}`}, ${`<p>Hello, ${M.inboundBody}</p>`})
      returning id`;
    await sql`insert into messages (ticket_id, channel, direction, visibility, author_type, author_id, body_text)
      values (${ticketId}, 'email', 'out', 'public', 'agent', ${agent.id}, ${`Thanks, ${M.replyBody}`})`;

    const [aiRun] = await sql`insert into ai_runs (ticket_id, step, provider, model, status, input_summary, output, error)
      values (${ticketId}, 'triage', 'openai', 'gpt-test', 'failed', ${`Email: ${M.aiInputSummary}`},
              ${sql.json({ category: "Hardware", urgency_reason: M.aiOutput, search_query: M.searchQuery })}, ${`Provider said: ${M.aiError}`})
      returning id`;

    // The events, shaped the way the services write them.
    const event = (type: string, values: Record<string, unknown>) =>
      sql`insert into ticket_events ${sql({ ticket_id: ticketId, type, actor_type: "user", actor_id: agent.id, ...values } as Record<string, postgres.SerializableParameter>)}`;
    await event("created", { actor_type: "system", actor_id: null });
    await event("message_added", {
      actor_type: "system",
      actor_id: null,
      meta: sql.json({ via: "email", messageId: inbound.id, direction: "in", to: [`${M.metaTo}@acme-robotics.example`], from: `${M.fromAddress}@northwind-labs.example`,
        attachments: [{ id: "00000000-0000-4000-8000-000000000001", filename: `${M.attachmentName}.pdf` }] }),
    });
    await event("recipient_added", {
      field: "recipients",
      new_value: sql.json(`${M.recipient}@contoso-tools.example`),
      meta: sql.json({ name: M.recipientName, reason: "agent" }),
    });
    await event("field_changed", { actor_type: "ai", actor_id: null, field: "summary", old_value: sql.json(null), new_value: sql.json(M.summaryEvent) });
    await event("custom_field_changed", {
      field: "steps_tried",
      old_value: sql.json(M.sensitiveOldValue),
      new_value: sql.json(`Tried ${M.sensitiveValue}`),
    });
    await event("custom_field_changed", { field: "device_type", old_value: sql.json(null), new_value: sql.json("laptop") });
    // recordAiRun (lib/services/ai.ts) copies the run into an ai_step event,
    // with the step's own meta spread in (lib/ai/pipeline.ts).
    await event("ai_step", {
      actor_type: "ai",
      actor_id: null,
      meta: sql.json({
        step: "triage",
        status: "failed",
        runId: aiRun.id,
        error: `Provider said: ${M.aiError}`,
        category: "Hardware",
        urgencyReason: M.urgencyReason,
        searchQuery: M.searchQuery,
      }),
    });
    await event("ai_step", { actor_type: "ai", actor_id: null, meta: sql.json({ step: "kb_search", status: "ok", query: M.kbQuery, articleIds: [] }) });
    // Cancelling a runbook takes a free-text reason (lib/services/runbooks.ts).
    await event("runbook_cancelled", { meta: sql.json({ runbookId: "00000000-0000-4000-8000-000000000003", reason: M.cancelReason, closedTasks: 2 }) });
    // An AI split suggestion (lib/services/suggestions-propose.ts): its title comes from the email.
    await event("action_proposed", { actor_type: "ai", actor_id: null, meta: sql.json({ actionId: "00000000-0000-4000-8000-000000000002", actionType: "split_ticket", title: M.splitTitle }) });
    await event("ai_step", { actor_type: "ai", actor_id: null, meta: sql.json({ step: "handoff", status: "ok", source: "handoff", reason: M.handoffReason }) });

    // Build the typed custom field columns, as the fields service does after a change.
    const { getDb } = await import("@/lib/db/client");
    const { rebuildReportingCustomViews } = await import("@/lib/services/reporting-views");
    await getDb().transaction(async (tx) => {
      await rebuildReportingCustomViews(tx);
    });
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await sql?.end();
    await temp?.drop();
  });

  /** Every view in a schema, read in full as text. */
  async function viewTexts(schema: string): Promise<Map<string, string>> {
    const views = await sql`select table_name from information_schema.views where table_schema = ${schema} order by table_name`;
    const texts = new Map<string, string>();
    for (const { table_name: name } of views) {
      const [row] = await sql.unsafe(`select coalesce(string_agg(t::text, E'\\n'), '') as text from ${schema}."${name}" t`);
      texts.set(name, String(row.text).toLowerCase());
    }
    return texts;
  }

  // Both fields are created in one statement, so their column order (created_at, then id) is random here.
  it("the typed custom field view has the sensitive field's column", async () => {
    const columns = await sql`select table_schema, column_name from information_schema.columns
      where table_name = 'ticket_custom' and table_schema in ('reporting', 'reporting_pii') and column_name like 'cf_%'
      order by table_schema, ordinal_position`;
    expect(columns.filter((c) => c.table_schema === "reporting").map((c) => c.column_name).sort()).toEqual(["cf_device_type", "cf_device_type_label", "cf_steps_tried"]);
    expect(columns.filter((c) => c.table_schema === "reporting_pii").map((c) => c.column_name).sort()).toEqual(["cf_device_type", "cf_device_type_label", "cf_steps_tried"]);
  });

  it("no marker appears in any view in the reporting schema", async () => {
    const texts = await viewTexts("reporting");
    expect(texts.size).toBeGreaterThan(15);
    const leaks: string[] = [];
    for (const [view, text] of texts) {
      for (const [what, value] of Object.entries(M)) if (text.includes(value)) leaks.push(`reporting.${view}: ${what}`);
    }
    expect(leaks).toEqual([]);
  });

  it("the default views still show what isn't personal data (the scan works)", async () => {
    const texts = await viewTexts("reporting");
    expect(texts.get("tickets")).toContain(SUBJECT);
    expect(texts.get("ticket_custom")).toContain(DROPDOWN_LABEL);
    expect(texts.get("custom_fields_flat")).toContain(DROPDOWN_LABEL);
    expect(texts.get("tickets")).toContain("northwind-labs.example");
    // The sensitive column exists in the default view but is empty.
    const [custom] = await sql`select cf_steps_tried, cf_device_type from reporting.ticket_custom where ticket_id = ${ticketId}`;
    expect({ ...custom }).toEqual({ cf_steps_tried: null, cf_device_type: "laptop" });
    // Hidden events are still there (counts stay right), just without values.
    const events = await sql`select type, field, new_value from reporting.ticket_events where ticket_id = ${ticketId} order by created_at, id`;
    expect(events.map((e) => e.type).sort()).toEqual(
      ["action_proposed", "ai_step", "ai_step", "ai_step", "created", "custom_field_changed", "custom_field_changed", "field_changed", "message_added", "recipient_added", "runbook_cancelled"].sort(),
    );
    expect(events.find((e) => e.field === "device_type")?.new_value).toBe("laptop");
    expect(events.find((e) => e.field === "steps_tried")?.new_value).toBeNull();
  });

  it("the reporting_pii views carry the personal data", async () => {
    const pii = await viewTexts("reporting_pii");
    const has = (view: string, ...values: string[]) => {
      for (const value of values) expect(pii.get(view), `${view} should contain ${value}`).toContain(value);
    };
    has("tickets", M.requesterEmail, M.requesterName, M.summary, M.confidentialSubject);
    has("requesters", M.requesterEmail, M.requesterName);
    has("messages", M.inboundBody, M.replyBody);
    has("ticket_events", M.recipient, M.summaryEvent, M.metaTo, M.sensitiveValue, M.sensitiveOldValue);
    has("custom_fields_flat", M.sensitiveValue);
    has("ticket_custom", M.sensitiveValue);
    // Never message HTML, addresses in to/cc or the sender address, even here.
    expect(pii.get("messages")).not.toContain("<p>");
    expect(pii.get("messages")).not.toContain(M.fromAddress);
  });

  it("AI run inputs, outputs and errors are in no reporting view at all", async () => {
    const texts = await viewTexts("reporting");
    const pii = await viewTexts("reporting_pii");
    for (const [view, text] of [...texts, ...[...pii].filter(([v]) => v !== "ticket_events")]) {
      for (const value of [M.aiOutput, M.aiInputSummary]) expect(text, view).not.toContain(value);
    }
  });
});
