// Writes the starter Power BI project (unseat-starter/) and the measures
// section of docs/power-bi-model-guide.md.
//
// Why a script: the model has about 150 columns, and every one must match a
// reporting view exactly. Writing them by hand would drift. This script
// builds the tables from lib/reporting/catalog.ts (the same list the
// database test checks against the real views) and keeps the measures,
// relationships and report pages in one readable place below.
//
// Run it after changing the catalog or anything in this file:
//
//   npm run powerbi:starter
//
// then commit the changed files. lib/reporting/powerbi-starter.test.ts fails
// if the project, the catalog and the model guide disagree.
//
// Node 22.18 or later runs the TypeScript catalog directly (type stripping).

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG } from "../../lib/reporting/catalog.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "unseat-starter");
const guidePath = join(here, "..", "..", "docs", "power-bi-model-guide.md");

const PROJECT = "Unseat";

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

/** Views loaded into the model, all from the default `reporting` schema. */
export const MODEL_TABLES = [
  // Facts
  "tickets",
  "ticket_events",
  "sla_results",
  "ai_runs",
  "kb_citations",
  // Dimensions
  "dates",
  "agents",
  "teams",
  "sla_policies",
  "kb_articles",
  "custom_field_options",
  "install",
  // Custom fields
  "ticket_custom",
  "custom_fields_flat",
];

/**
 * Columns left out in Power Query. Power BI doesn't load Postgres arrays,
 * and tags_text has the same tags as text.
 */
const REMOVED_COLUMNS = { tickets: ["tags"] };

/**
 * Relationships: "from" is the many side (the fact), "to" the one side (the
 * dimension). Filters flow from the dimension to the fact, except the one to
 * one link between tickets and ticket_custom, which filters both ways.
 */
export const RELATIONSHIPS = [
  { from: "tickets.created_date_local", to: "dates.date", active: true },
  { from: "tickets.resolved_date_local", to: "dates.date", active: false },
  { from: "tickets.assignee_id", to: "agents.user_id", active: true },
  { from: "tickets.team_id", to: "teams.id", active: true },
  { from: "tickets.sla_policy_id", to: "sla_policies.id", active: true },
  { from: "ticket_events.ticket_id", to: "tickets.id", active: true },
  { from: "sla_results.ticket_id", to: "tickets.id", active: true },
  { from: "ai_runs.ticket_id", to: "tickets.id", active: true },
  { from: "kb_citations.ticket_id", to: "tickets.id", active: true },
  { from: "kb_citations.article_id", to: "kb_articles.id", active: true },
  { from: "custom_fields_flat.ticket_id", to: "tickets.id", active: true },
  { from: "ticket_custom.ticket_id", to: "tickets.id", active: true, oneToOne: true },
];

// Shared DAX pieces. Every measure applies the date range itself, to the
// timestamp lib/reports/metrics.ts names, using the *_date_local columns
// (the org time zone, like the Reports page). REMOVEFILTERS(dates) stops the
// dates relationship from also filtering tickets by created date.
const RANGE = ["VAR _from = MIN ( dates[date] )", "VAR _to = MAX ( dates[date] )"];
const inRange = (col) => [`${col} >= _from,`, `${col} <= _to,`];
// The Reports page leaves out merged tickets (duplicates) and HR runbook task
// tickets (internal steps) unless a filter asks for them.
const COUNTED = ["tickets[is_merged] = FALSE (),", "tickets[is_runbook_task] = FALSE ()"];
const NOT_TASK = ["tickets[is_runbook_task] = FALSE ()"];
const indent = (lines, n) => lines.map((l) => (l ? "    ".repeat(n) + l : l));

/**
 * Measures. `metric` is the id in lib/reports/metrics.ts whose definition the
 * measure follows (null for extras the Reports page doesn't show).
 */
export const MEASURES = [
  {
    name: "Tickets created",
    metric: "tickets_created",
    folder: "Volume",
    format: "#,0",
    dax: [
      ...RANGE,
      "RETURN",
      "    CALCULATE (",
      "        DISTINCTCOUNT ( ticket_events[ticket_id] ),",
      "        REMOVEFILTERS ( dates ),",
      '        ticket_events[type] = "created",',
      ...indent(inRange("ticket_events[created_date_local]"), 2),
      ...indent(COUNTED, 2),
      "    )",
    ],
  },
  {
    name: "Tickets resolved",
    metric: "tickets_resolved",
    folder: "Volume",
    format: "#,0",
    dax: [
      ...RANGE,
      "RETURN",
      "    CALCULATE (",
      "        COUNTROWS ( tickets ),",
      "        REMOVEFILTERS ( dates ),",
      '        tickets[status] IN { "resolved", "closed" },',
      ...indent(inRange("tickets[resolved_date_local]"), 2),
      ...indent(COUNTED, 2),
      "    )",
    ],
  },
  {
    name: "Open tickets",
    metric: "tickets_open",
    folder: "Volume",
    format: "#,0",
    dax: [
      "CALCULATE (",
      "    COUNTROWS ( tickets ),",
      "    REMOVEFILTERS ( dates ),",
      "    tickets[is_open] = TRUE (),",
      ...indent(COUNTED, 1),
      ")",
    ],
  },
  ...["Median", "P90"].map((which) => ({
    name: `${which} first response hours`,
    metric: "first_response_time",
    folder: "Response times",
    format: "#,0.0",
    dax: [
      ...RANGE,
      "VAR _responded =",
      "    CALCULATETABLE (",
      "        tickets,",
      "        REMOVEFILTERS ( dates ),",
      ...indent(inRange("tickets[first_response_date_local]"), 2),
      ...indent(COUNTED, 2),
      "    )",
      "RETURN",
      "    IF (",
      "        ISEMPTY ( _responded ),",
      "        BLANK (),",
      `        PERCENTILEX.INC ( _responded, tickets[first_response_seconds], ${which === "Median" ? "0.5" : "0.9"} ) / 3600`,
      "    )",
    ],
  })),
  ...["Median", "P90"].map((which) => ({
    name: `${which} resolution hours`,
    metric: "resolution_time",
    folder: "Response times",
    format: "#,0.0",
    dax: [
      ...RANGE,
      "VAR _resolved =",
      "    CALCULATETABLE (",
      "        tickets,",
      "        REMOVEFILTERS ( dates ),",
      '        tickets[status] IN { "resolved", "closed" },',
      ...indent(inRange("tickets[resolved_date_local]"), 2),
      ...indent(COUNTED, 2),
      "    )",
      "RETURN",
      "    IF (",
      "        ISEMPTY ( _resolved ),",
      "        BLANK (),",
      `        PERCENTILEX.INC ( _resolved, tickets[resolution_seconds], ${which === "Median" ? "0.5" : "0.9"} ) / 3600`,
      "    )",
    ],
  })),
  {
    name: "Resolved by AI",
    metric: "ai_resolved",
    folder: "AI",
    format: "#,0",
    dax: [
      ...RANGE,
      "RETURN",
      "    CALCULATE (",
      "        COUNTROWS ( tickets ),",
      "        REMOVEFILTERS ( dates ),",
      '        tickets[status] IN { "resolved", "closed" },',
      "        tickets[ai_resolved] = TRUE (),",
      ...indent(inRange("tickets[resolved_date_local]"), 2),
      ...indent(COUNTED, 2),
      "    )",
    ],
  },
  {
    name: "Resolved by AI %",
    metric: "ai_resolved_rate",
    folder: "AI",
    format: "0.0%",
    dax: ["DIVIDE ( [Resolved by AI], [Tickets resolved] )"],
  },
  {
    name: "AI cost",
    metric: "ai_cost",
    folder: "AI",
    format: "\\$#,0.00",
    dax: [
      ...RANGE,
      "RETURN",
      "    CALCULATE (",
      "        SUM ( ai_runs[cost_usd] ),",
      "        REMOVEFILTERS ( dates ),",
      ...indent(inRange("ai_runs[created_date_local]"), 2),
      ...indent(NOT_TASK, 2),
      "    )",
    ],
  },
  {
    name: "Reopen rate",
    metric: "reopen_rate",
    folder: "Quality",
    format: "0.0%",
    dax: [
      ...RANGE,
      "-- Each ticket's first \"resolved\" event in range.",
      "VAR _resolved =",
      "    CALCULATETABLE (",
      "        ADDCOLUMNS (",
      "            VALUES ( ticket_events[ticket_id] ),",
      '            "@first_resolved", CALCULATE ( MIN ( ticket_events[created_at] ) )',
      "        ),",
      "        REMOVEFILTERS ( dates ),",
      '        ticket_events[type] = "resolved",',
      ...indent(inRange("ticket_events[created_date_local]"), 2),
      ...indent(COUNTED, 2),
      "    )",
      "-- Of those, the ones with a \"reopened\" event afterwards.",
      "VAR _reopened =",
      "    FILTER (",
      "        _resolved,",
      "        VAR _id = ticket_events[ticket_id]",
      "        VAR _at = [@first_resolved]",
      "        RETURN",
      "            NOT ISEMPTY (",
      "                CALCULATETABLE (",
      "                    ticket_events,",
      "                    REMOVEFILTERS ( dates ),",
      "                    REMOVEFILTERS ( ticket_events ),",
      "                    ticket_events[ticket_id] = _id,",
      '                    ticket_events[type] = "reopened",',
      "                    ticket_events[created_at] > _at",
      "                )",
      "            )",
      "    )",
      "RETURN",
      "    DIVIDE ( COUNTROWS ( _reopened ), COUNTROWS ( _resolved ) )",
    ],
  },
  {
    name: "SLA breaches",
    metric: "sla_breaches",
    folder: "SLA",
    format: "#,0",
    dax: [
      ...RANGE,
      "RETURN",
      "    CALCULATE (",
      "        COUNTROWS ( ticket_events ),",
      "        REMOVEFILTERS ( dates ),",
      '        ticket_events[type] = "sla_breached",',
      ...indent(inRange("ticket_events[created_date_local]"), 2),
      // Breaches on a ticket before it was merged still count.
      ...indent(NOT_TASK, 2),
      "    )",
    ],
  },
  {
    name: "First response SLA %",
    metric: "sla_first_response_compliance",
    folder: "SLA",
    format: "0.0%",
    dax: [
      ...RANGE,
      "-- Responded, or the due time has passed (seconds_to_spare <= 0). The range",
      "-- applies to the earlier of the response and the due time.",
      "VAR _eligible =",
      "    CALCULATETABLE (",
      "        FILTER (",
      "            ADDCOLUMNS (",
      "                sla_results,",
      '                "@range_date",',
      "                    VAR _due = RELATED ( tickets[first_response_due_date_local] )",
      "                    RETURN",
      "                        IF (",
      "                            ISBLANK ( sla_results[achieved_at] ),",
      "                            _due,",
      "                            MIN ( RELATED ( tickets[first_response_date_local] ), _due )",
      "                        )",
      "            ),",
      "            NOT ISBLANK ( sla_results[due_at] )",
      "                && ( NOT ISBLANK ( sla_results[achieved_at] ) || sla_results[seconds_to_spare] <= 0 )",
      "                && [@range_date] >= _from",
      "                && [@range_date] <= _to",
      "        ),",
      "        REMOVEFILTERS ( dates ),",
      '        sla_results[target] = "first_response",',
      ...indent(COUNTED, 2),
      "    )",
      "VAR _met =",
      "    FILTER (",
      "        _eligible,",
      "        NOT ISBLANK ( sla_results[achieved_at] ) && sla_results[achieved_at] <= sla_results[due_at]",
      "    )",
      "RETURN",
      "    DIVIDE ( COUNTROWS ( _met ), COUNTROWS ( _eligible ) )",
    ],
  },
  {
    name: "Resolution SLA %",
    metric: "sla_resolution_compliance",
    folder: "SLA",
    format: "0.0%",
    dax: [
      ...RANGE,
      "-- Resolved (or closed), or the due time has passed. The range applies to",
      "-- the earlier of the resolve and the due time.",
      "VAR _eligible =",
      "    CALCULATETABLE (",
      "        FILTER (",
      "            ADDCOLUMNS (",
      "                sla_results,",
      '                "@done",',
      '                    RELATED ( tickets[status] ) IN { "resolved", "closed" }',
      "                        && NOT ISBLANK ( sla_results[achieved_at] ),",
      '                "@range_date",',
      "                    VAR _due = RELATED ( tickets[resolution_due_date_local] )",
      "                    RETURN",
      "                        IF (",
      '                            RELATED ( tickets[status] ) IN { "resolved", "closed" }',
      "                                && NOT ISBLANK ( sla_results[achieved_at] ),",
      "                            MIN ( RELATED ( tickets[resolved_date_local] ), _due ),",
      "                            _due",
      "                        )",
      "            ),",
      "            NOT ISBLANK ( sla_results[due_at] )",
      "                && ( [@done] || ( ISBLANK ( sla_results[achieved_at] ) && sla_results[seconds_to_spare] <= 0 ) )",
      "                && [@range_date] >= _from",
      "                && [@range_date] <= _to",
      "        ),",
      "        REMOVEFILTERS ( dates ),",
      '        sla_results[target] = "resolution",',
      ...indent(COUNTED, 2),
      "    )",
      "VAR _met =",
      "    FILTER ( _eligible, [@done] && sla_results[achieved_at] <= sla_results[due_at] )",
      "RETURN",
      "    DIVIDE ( COUNTROWS ( _met ), COUNTROWS ( _eligible ) )",
    ],
  },
  {
    name: "KB citations",
    metric: null,
    folder: "AI",
    format: "#,0",
    dax: [
      ...RANGE,
      "RETURN",
      "    CALCULATE (",
      "        COUNTROWS ( kb_citations ),",
      "        REMOVEFILTERS ( dates ),",
      ...indent(inRange("kb_citations[created_date_local]"), 2),
      ...indent(NOT_TASK, 2),
      "    )",
    ],
  },
];

// ---------------------------------------------------------------------------
// Report pages: a date slicer, cards and a chart or table each. Kept small on
// purpose; arrange and restyle them in Power BI Desktop.
// ---------------------------------------------------------------------------

const card = (measure) => ({ type: "card", values: [{ measure }] });
const PAGES = [
  {
    name: "overview",
    title: "Overview",
    cards: ["Tickets created", "Tickets resolved", "Open tickets", "Median first response hours", "Resolved by AI %", "Reopen rate"],
    main: { type: "clusteredColumnChart", category: { table: "dates", column: "date" }, values: [{ measure: "Tickets created" }] },
  },
  {
    name: "sla",
    title: "SLA",
    cards: ["First response SLA %", "Resolution SLA %", "SLA breaches", "P90 first response hours"],
    main: { type: "clusteredBarChart", category: { table: "sla_policies", column: "name" }, values: [{ measure: "First response SLA %" }] },
  },
  {
    name: "agents",
    title: "Agents and departments",
    cards: ["Open tickets", "Tickets resolved", "Median resolution hours"],
    main: {
      type: "tableEx",
      category: { table: "agents", column: "name" },
      values: [{ measure: "Open tickets" }, { measure: "Tickets resolved" }, { measure: "Median first response hours" }],
    },
    second: { type: "clusteredBarChart", category: { table: "teams", column: "name" }, values: [{ measure: "Tickets created" }] },
  },
  {
    name: "ai",
    title: "AI and KB",
    cards: ["Resolved by AI", "Resolved by AI %", "AI cost", "KB citations"],
    main: { type: "clusteredBarChart", category: { table: "kb_articles", column: "title" }, values: [{ measure: "KB citations" }] },
  },
  {
    name: "custom_fields",
    title: "Custom fields",
    cards: ["Tickets created"],
    main: {
      type: "tableEx",
      category: { table: "custom_fields_flat", column: "field_label" },
      extra: { table: "custom_fields_flat", column: "value_label" },
      values: [{ measure: "Tickets created" }, { measure: "Open tickets" }],
    },
  },
];

// ---------------------------------------------------------------------------
// Writers
// ---------------------------------------------------------------------------

/** A stable GUID from a seed, so re-running the script changes nothing. */
function guid(seed) {
  const h = createHash("sha256").update(`unseat-starter:${seed}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** TMDL names with anything but letters, digits and underscores are quoted. */
const tmdlName = (name) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

const DATA_TYPES = {
  uuid: "string",
  text: "string",
  integer: "int64",
  bigint: "int64",
  numeric: "double",
  boolean: "boolean",
  date: "dateTime",
  timestamptz: "dateTime",
  jsonb: "string",
  "text[]": "string",
};

function columnTmdl(table, col) {
  const lines = [`\tcolumn ${tmdlName(col.name)}`, `\t\tdataType: ${DATA_TYPES[col.type]}`];
  if (col.type === "date") lines.push("\t\tformatString: yyyy-mm-dd");
  if (col.type === "timestamptz") lines.push("\t\tformatString: General Date");
  if (col.type === "numeric") lines.push("\t\tformatString: 0.######");
  if (table === "dates" && col.name === "date") lines.push("\t\tisKey");
  lines.push(`\t\tlineageTag: ${guid(`column:${table}.${col.name}`)}`);
  // Ids, numbers that are labels and years shouldn't be summed by default.
  const summable = ["integer", "bigint", "numeric"].includes(col.type) && !/(_number|^number|^position|^sort|^year|^quarter|^month|^iso_|^day_of_week)$/.test(col.name);
  lines.push(`\t\tsummarizeBy: ${summable ? "sum" : "none"}`);
  lines.push(`\t\tsourceColumn: ${col.name}`);
  lines.push("");
  if (col.type === "date") lines.push("\t\tannotation UnderlyingDateTimeDataType = Date", "");
  lines.push("\t\tannotation SummarizationSetBy = Automatic", "");
  return lines.join("\n");
}

function measureTmdl(m) {
  return [
    `\tmeasure ${tmdlName(m.name)} =`,
    ...m.dax.map((l) => (l ? `\t\t\t${l}` : "")),
    `\t\tformatString: ${m.format}`,
    `\t\tdisplayFolder: ${m.folder}`,
    `\t\tlineageTag: ${guid(`measure:${m.name}`)}`,
    "",
  ].join("\n");
}

function partitionTmdl(table) {
  const removed = REMOVED_COLUMNS[table];
  const step = `reporting_${table}`;
  const lines = [
    "let",
    "    Source = PostgreSQL.Database(Server, Database),",
    `    ${step} = Source{[Schema = "reporting", Item = "${table}"]}[Data]${removed ? "," : ""}`,
  ];
  if (removed) lines.push(`    Removed = Table.RemoveColumns(${step}, {${removed.map((c) => `"${c}"`).join(", ")}})`);
  lines.push("in", `    ${removed ? "Removed" : step}`);
  return [`\tpartition ${tmdlName(table)} = m`, "\t\tmode: import", "\t\tsource =", ...lines.map((l) => `\t\t\t\t${l}`), ""].join("\n");
}

function tableTmdl(name) {
  const view = CATALOG.find((v) => v.schema === "reporting" && v.name === name);
  if (!view) throw new Error(`No catalog view reporting.${name}`);
  const removed = REMOVED_COLUMNS[name] ?? [];
  const parts = [`table ${tmdlName(name)}`];
  if (name === "dates") parts.push("\tdataCategory: Time");
  parts.push(`\tlineageTag: ${guid(`table:${name}`)}`, "");
  if (name === "tickets") for (const m of MEASURES) parts.push(measureTmdl(m));
  for (const col of view.columns) if (!removed.includes(col.name)) parts.push(columnTmdl(name, col));
  parts.push(partitionTmdl(name));
  parts.push("\tannotation PBI_ResultType = Table", "");
  return parts.join("\n");
}

function relationshipsTmdl() {
  return RELATIONSHIPS.map((r) => {
    const [ft, fc] = r.from.split(".");
    const [tt, tc] = r.to.split(".");
    const lines = [`relationship ${guid(`rel:${r.from}->${r.to}`)}`];
    if (!r.active) lines.push("\tisActive: false");
    if (r.oneToOne) lines.push("\tfromCardinality: one", "\tcrossFilteringBehavior: bothDirections");
    lines.push(`\tfromColumn: ${tmdlName(ft)}.${tmdlName(fc)}`, `\ttoColumn: ${tmdlName(tt)}.${tmdlName(tc)}`, "");
    return lines.join("\n");
  }).join("\n");
}

const EXPRESSIONS = `expression Server = "localhost:5432" meta [IsParameterQuery = true, Type = "Text", IsParameterQueryRequired = true]
\tlineageTag: ${guid("expression:Server")}

\tannotation PBI_ResultType = Text

expression Database = "unseat" meta [IsParameterQuery = true, Type = "Text", IsParameterQueryRequired = true]
\tlineageTag: ${guid("expression:Database")}

\tannotation PBI_ResultType = Text
`;

function modelTmdl() {
  const order = JSON.stringify(["Server", "Database", ...MODEL_TABLES]);
  return [
    "model Model",
    "\tculture: en-US",
    "\tdefaultPowerBIDataSourceVersion: powerBI_V3",
    "\tsourceQueryCulture: en-US",
    "\tdataAccessOptions",
    "\t\tlegacyRedirects",
    "\t\treturnErrorValuesAsNull",
    "",
    `annotation PBI_QueryOrder = ${order}`,
    "",
    // No hidden auto date tables: the model has its own dates table.
    "annotation __PBI_TimeIntelligenceEnabled = 0",
    "",
    ...MODEL_TABLES.map((t) => `ref table ${tmdlName(t)}`),
    "",
  ].join("\n");
}

// PBIR report files ---------------------------------------------------------

const SCHEMA = "https://developer.microsoft.com/json-schemas/fabric";

const field = (f) =>
  f.measure
    ? {
        field: { Measure: { Expression: { SourceRef: { Entity: "tickets" } }, Property: f.measure } },
        queryRef: `tickets.${f.measure}`,
        nativeQueryRef: f.measure,
      }
    : {
        field: { Column: { Expression: { SourceRef: { Entity: f.table } }, Property: f.column } },
        queryRef: `${f.table}.${f.column}`,
        nativeQueryRef: f.column,
      };

function visualJson(name, position, spec) {
  let queryState;
  if (spec.type === "card") queryState = { Values: { projections: spec.values.map(field) } };
  else if (spec.type === "slicer") queryState = { Values: { projections: [field(spec.category)] } };
  else if (spec.type === "tableEx")
    queryState = { Values: { projections: [field(spec.category), ...(spec.extra ? [field(spec.extra)] : []), ...spec.values.map(field)] } };
  else queryState = { Category: { projections: [{ ...field(spec.category), active: true }] }, Y: { projections: spec.values.map(field) } };
  return {
    $schema: `${SCHEMA}/item/report/definition/visualContainer/2.13.0/schema.json`,
    name,
    position: { ...position, z: 0 },
    visual: { visualType: spec.type, query: { queryState }, drillFilterOtherVisuals: true },
  };
}

function pageVisuals(page) {
  const visuals = [];
  // A date slicer on every page: the measures use its range like the Reports page date picker.
  visuals.push(["date_slicer", { x: 20, y: 20, width: 300, height: 80 }, { type: "slicer", category: { table: "dates", column: "date" } }]);
  const cardWidth = Math.floor((1240 - 320 - 20 * page.cards.length) / page.cards.length);
  page.cards.forEach((m, i) =>
    visuals.push([`card_${i + 1}`, { x: 340 + i * (cardWidth + 20), y: 20, width: cardWidth, height: 120 }, card(m)]),
  );
  const mainWidth = page.second ? 610 : 1240;
  visuals.push(["main", { x: 20, y: 160, width: mainWidth, height: 540 }, page.main]);
  if (page.second) visuals.push(["second", { x: 650, y: 160, width: 610, height: 540 }, page.second]);
  return visuals;
}

// ---------------------------------------------------------------------------
// Write everything
// ---------------------------------------------------------------------------

function write(path, content) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
}

function buildProject() {
  // Start clean so a renamed page or table doesn't leave old files behind.
  rmSync(join(root, `${PROJECT}.SemanticModel`), { recursive: true, force: true });
  rmSync(join(root, `${PROJECT}.Report`), { recursive: true, force: true });

  write(`${PROJECT}.pbip`, {
    $schema: `${SCHEMA}/pbip/pbipProperties/1.0.0/schema.json`,
    version: "1.0",
    artifacts: [{ report: { path: `${PROJECT}.Report` } }],
    settings: { enableAutoRecovery: true },
  });
  write(".gitignore", "**/.pbi/localSettings.json\n**/.pbi/cache.abf\n");

  // Semantic model
  const sm = `${PROJECT}.SemanticModel`;
  write(`${sm}/definition.pbism`, { $schema: `${SCHEMA}/item/semanticModel/definitionProperties/1.0.0/schema.json`, version: "4.0", settings: {} });
  write(`${sm}/.platform`, {
    $schema: `${SCHEMA}/gitIntegration/platformProperties/2.0.0/schema.json`,
    metadata: { type: "SemanticModel", displayName: PROJECT },
    config: { version: "2.0", logicalId: guid("platform:semantic-model") },
  });
  write(`${sm}/definition/database.tmdl`, "database\n\tcompatibilityLevel: 1567\n\n");
  write(`${sm}/definition/model.tmdl`, modelTmdl());
  write(`${sm}/definition/expressions.tmdl`, EXPRESSIONS);
  write(`${sm}/definition/relationships.tmdl`, relationshipsTmdl());
  for (const t of MODEL_TABLES) write(`${sm}/definition/tables/${t}.tmdl`, tableTmdl(t));

  // Report
  const rp = `${PROJECT}.Report`;
  write(`${rp}/definition.pbir`, {
    $schema: `${SCHEMA}/item/report/definitionProperties/2.0.0/schema.json`,
    version: "4.0",
    datasetReference: { byPath: { path: `../${sm}` } },
  });
  write(`${rp}/.platform`, {
    $schema: `${SCHEMA}/gitIntegration/platformProperties/2.0.0/schema.json`,
    metadata: { type: "Report", displayName: PROJECT },
    config: { version: "2.0", logicalId: guid("platform:report") },
  });
  write(`${rp}/definition/version.json`, { $schema: `${SCHEMA}/item/report/definition/versionMetadata/1.0.0/schema.json`, version: "2.0.0" });
  write(`${rp}/definition/report.json`, {
    $schema: `${SCHEMA}/item/report/definition/report/3.3.0/schema.json`,
    themeCollection: {},
    settings: { useStylableVisualContainerHeader: true, defaultDrillFilterOtherVisuals: true },
  });
  write(`${rp}/definition/pages/pages.json`, {
    $schema: `${SCHEMA}/item/report/definition/pagesMetadata/1.1.0/schema.json`,
    pageOrder: PAGES.map((p) => p.name),
    activePageName: PAGES[0].name,
  });
  for (const page of PAGES) {
    write(`${rp}/definition/pages/${page.name}/page.json`, {
      $schema: `${SCHEMA}/item/report/definition/page/2.1.0/schema.json`,
      name: page.name,
      displayName: page.title,
      displayOption: "FitToPage",
      height: 720,
      width: 1280,
    });
    for (const [name, position, spec] of pageVisuals(page)) {
      write(`${rp}/definition/pages/${page.name}/visuals/${name}/visual.json`, visualJson(name, position, spec));
    }
  }
}

// The measures section of the model guide, between two marker comments.
function updateGuide() {
  const metrics = readFileSync(join(here, "..", "..", "lib", "reports", "metrics.ts"), "utf8");
  const definitionOf = (id) => {
    // The definition string in METRICS (may be split over two lines, may contain \" escapes).
    const block = metrics.slice(metrics.indexOf(`  ${id}: {`));
    const match = block.match(/definition:\s*\n?\s*"((?:[^"\\]|\\.)*)"/);
    if (!match) throw new Error(`No definition for ${id} in lib/reports/metrics.ts`);
    return JSON.parse(`"${match[1]}"`);
  };
  const out = [];
  for (const m of MEASURES) {
    out.push(`### ${m.name}`, "");
    out.push(
      m.metric
        ? `Reports page definition (\`${m.metric}\`): ${definitionOf(m.metric)}`
        : "Not on the Reports page: an extra for the starter's AI and KB page.",
    );
    out.push("", "```dax", `${m.name} =`, ...m.dax.map((l) => (l ? `    ${l}` : "")), "```", "");
  }
  const start = "<!-- measures:start (generated by integrations/powerbi/build-starter.mjs) -->";
  const end = "<!-- measures:end -->";
  const guide = readFileSync(guidePath, "utf8");
  const a = guide.indexOf(start);
  const b = guide.indexOf(end);
  if (a < 0 || b < 0) throw new Error(`Missing measure markers in ${guidePath}`);
  writeFileSync(guidePath, `${guide.slice(0, a + start.length)}\n\n${out.join("\n")}\n${guide.slice(b)}`);
}

buildProject();
updateGuide();
console.log(`Wrote ${root} and the measures section of docs/power-bi-model-guide.md`);
