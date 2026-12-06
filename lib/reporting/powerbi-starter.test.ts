// The starter Power BI project (integrations/powerbi/unseat-starter/), the
// written model guide (docs/power-bi-model-guide.md) and the reporting
// catalog must describe the same model:
// - every table in the project is a reporting view, with the catalog's columns;
// - every table, relationship and measure the guide names is in the project,
//   and every measure in the project is in the guide, with the same DAX;
// - each measure's quoted definition is the current one from lib/reports/metrics.ts;
// - DAX and report visuals only use columns and measures that exist.
//
// Fix a failure by editing integrations/powerbi/build-starter.mjs (or the
// guide's hand-written parts) and running `npm run powerbi:starter`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { METRICS, type MetricId } from "@/lib/reports/metrics";
import { catalogView } from "./catalog";

const PROJECT = "integrations/powerbi/unseat-starter";
const MODEL = `${PROJECT}/Unseat.SemanticModel/definition`;
const REPORT = `${PROJECT}/Unseat.Report/definition`;
const GUIDE = "docs/power-bi-model-guide.md";

// ---------------------------------------------------------------------------
// A small TMDL reader: enough for tables, columns, measures, partitions and
// relationships. TMDL nests by tab indentation; a multi-line expression
// continues while lines are indented deeper than the object's properties.
// ---------------------------------------------------------------------------

type TmdlColumn = { name: string; dataType: string };
type TmdlMeasure = { name: string; expression: string };
type TmdlTable = { name: string; columns: TmdlColumn[]; measures: TmdlMeasure[]; partitionSource: string; dataCategory?: string; keyColumns: string[] };
type TmdlRelationship = { from: string; to: string; active: boolean; oneToOne: boolean; both: boolean };

const unquote = (name: string) => (name.startsWith("'") ? name.slice(1, -1).replace(/''/g, "'") : name);
const tabs = (line: string) => line.match(/^\t*/)![0].length;

/** Lines after `start` indented deeper than `depth`, without that indentation (blank lines kept inside). */
function block(lines: string[], start: number, depth: number): string[] {
  const out: string[] = [];
  for (let i = start; i < lines.length; i++) {
    if (lines[i].trim() !== "" && tabs(lines[i]) <= depth) break;
    out.push(lines[i].slice(depth + 1));
  }
  while (out.length && out.at(-1)!.trim() === "") out.pop();
  return out;
}

function readTable(path: string): TmdlTable {
  const lines = readFileSync(path, "utf8").replace(/\r\n/g, "\n").split("\n");
  const name = unquote(lines[0].replace(/^table /, "").trim());
  const table: TmdlTable = { name, columns: [], measures: [], partitionSource: "", keyColumns: [] };
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (tabs(line) === 1 && line.trim().startsWith("dataCategory:")) table.dataCategory = line.split(":")[1].trim();
    const column = line.match(/^\tcolumn ('(?:[^']|'')+'|\S+)/);
    if (column) {
      const props = block(lines, i + 1, 1);
      const dataType = props.find((p) => p.trim().startsWith("dataType:"))?.split(":")[1].trim() ?? "";
      table.columns.push({ name: unquote(column[1]), dataType });
      if (props.some((p) => p.trim() === "isKey")) table.keyColumns.push(unquote(column[1]));
    }
    const measure = line.match(/^\tmeasure ('(?:[^']|'')+'|\S+) =\s*(.*)$/);
    if (measure) {
      // The expression: the rest of the line, or the lines indented past the properties (3 tabs).
      const body = measure[2] ? [measure[2]] : block(lines, i + 1, 2);
      table.measures.push({ name: unquote(measure[1]), expression: body.join("\n").trim() });
    }
    if (/^\tpartition /.test(line)) table.partitionSource = block(lines, i + 1, 1).join("\n");
  }
  return table;
}

function readRelationships(path: string): TmdlRelationship[] {
  const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  return text
    .split(/^relationship /m)
    .slice(1)
    .map((chunk) => {
      const prop = (key: string) => chunk.match(new RegExp(`^\\t${key}: (.+)$`, "m"))?.[1].trim();
      const col = (ref: string) => ref.split(".").map(unquote).join(".");
      return {
        from: col(prop("fromColumn")!),
        to: col(prop("toColumn")!),
        active: prop("isActive") !== "false",
        oneToOne: prop("fromCardinality") === "one",
        both: prop("crossFilteringBehavior") === "bothDirections",
      };
    });
}

const tables = readdirSync(`${MODEL}/tables`)
  .filter((f) => f.endsWith(".tmdl"))
  .map((f) => readTable(join(MODEL, "tables", f)));
const tableByName = new Map(tables.map((t) => [t.name, t]));
const relationships = readRelationships(`${MODEL}/relationships.tmdl`);
const measures = tables.flatMap((t) => t.measures);
const guide = readFileSync(GUIDE, "utf8").replace(/\r\n/g, "\n");

const TMDL_TYPES: Record<string, string> = {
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

/** Columns the starter removes in Power Query (see build-starter.mjs). */
const REMOVED: Record<string, string[]> = { tickets: ["tags"] };

/** A section of the guide, from its "## n. Title" heading to the next one. */
function guideSection(title: string): string {
  const start = guide.indexOf(`## ${title}`);
  expect(start, `guide section "${title}"`).toBeGreaterThanOrEqual(0);
  const next = guide.indexOf("\n## ", start + 3);
  return guide.slice(start, next < 0 ? undefined : next);
}

describe("starter Power BI project files", () => {
  it("has the files Power BI Desktop needs", () => {
    for (const file of [
      `${PROJECT}/Unseat.pbip`,
      `${PROJECT}/Unseat.SemanticModel/definition.pbism`,
      `${MODEL}/model.tmdl`,
      `${MODEL}/database.tmdl`,
      `${MODEL}/expressions.tmdl`,
      `${MODEL}/relationships.tmdl`,
      `${PROJECT}/Unseat.Report/definition.pbir`,
      `${REPORT}/version.json`,
      `${REPORT}/report.json`,
      `${REPORT}/pages/pages.json`,
    ]) {
      expect(existsSync(file), file).toBe(true);
    }
    const pbism = JSON.parse(readFileSync(`${PROJECT}/Unseat.SemanticModel/definition.pbism`, "utf8"));
    // Version 4.0 or above is what lets the model be TMDL files instead of model.bim.
    expect(Number(pbism.version)).toBeGreaterThanOrEqual(4);
  });

  it("asks for Server and Database as parameters", () => {
    const expressions = readFileSync(`${MODEL}/expressions.tmdl`, "utf8");
    expect(expressions).toMatch(/^expression Server = .*IsParameterQuery = true/m);
    expect(expressions).toMatch(/^expression Database = .*IsParameterQuery = true/m);
  });

  it("lists every table file in model.tmdl", () => {
    const model = readFileSync(`${MODEL}/model.tmdl`, "utf8");
    const refs = [...model.matchAll(/^ref table (\S+)/gm)].map((m) => unquote(m[1]));
    expect(refs.sort()).toEqual(tables.map((t) => t.name).sort());
  });
});

describe("starter model matches the reporting catalog", () => {
  it.each(tables.map((t) => [t.name, t] as const))("table %s is a reporting view with the catalog's columns", (name, table) => {
    const view = catalogView(`reporting.${name}`);
    expect(view, `reporting.${name} in lib/reporting/catalog.ts`).toBeDefined();
    const expected = view!.columns.filter((c) => !(REMOVED[name] ?? []).includes(c.name)).map((c) => ({ name: c.name, dataType: TMDL_TYPES[c.type] }));
    expect(table.columns).toEqual(expected);
    // Reads the view through the Server and Database parameters.
    expect(table.partitionSource).toContain("PostgreSQL.Database(Server, Database)");
    expect(table.partitionSource).toContain(`[Schema = "reporting", Item = "${name}"]`);
  });

  it("never picks columns in ticket_custom, so new custom fields appear on refresh", () => {
    const source = tableByName.get("ticket_custom")!.partitionSource;
    expect(source).not.toMatch(/Table\.(SelectColumns|RemoveColumns|RemoveOtherColumns)/);
  });

  it("marks dates as the date table", () => {
    const dates = tableByName.get("dates")!;
    expect(dates.dataCategory).toBe("Time");
    expect(dates.keyColumns).toEqual(["date"]);
  });

  it("relationships join real columns", () => {
    for (const r of relationships) {
      for (const ref of [r.from, r.to]) {
        const [t, c] = ref.split(".");
        expect(tableByName.get(t)?.columns.map((x) => x.name), ref).toContain(c);
      }
    }
  });

  it("DAX only uses tables and columns that exist", () => {
    for (const m of measures) {
      for (const ref of m.expression.matchAll(/\b([a-z_]+)\[([a-z_]+)\]/g)) {
        const [, t, c] = ref;
        expect(tableByName.get(t)?.columns.map((x) => x.name), `${m.name}: ${t}[${c}]`).toContain(c);
      }
      // [Other measure] references.
      for (const ref of m.expression.matchAll(/(?<![a-z_\]])\[([^\]@]+)\]/g)) {
        expect(measures.map((x) => x.name), `${m.name}: [${ref[1]}]`).toContain(ref[1]);
      }
    }
  });

  it("report visuals only use measures and columns that exist", () => {
    const pagesDir = `${REPORT}/pages`;
    const pages = readdirSync(pagesDir).filter((p) => existsSync(join(pagesDir, p, "page.json")));
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) {
      const visualsDir = join(pagesDir, page, "visuals");
      for (const v of readdirSync(visualsDir)) {
        const text = readFileSync(join(visualsDir, v, "visual.json"), "utf8");
        for (const m of text.matchAll(/"Measure": \{\s*"Expression": \{\s*"SourceRef": \{\s*"Entity": "([^"]+)"\s*\}\s*\},\s*"Property": "([^"]+)"/g)) {
          expect(tableByName.get(m[1])?.measures.map((x) => x.name), `${page}/${v}`).toContain(m[2]);
        }
        for (const c of text.matchAll(/"Column": \{\s*"Expression": \{\s*"SourceRef": \{\s*"Entity": "([^"]+)"\s*\}\s*\},\s*"Property": "([^"]+)"/g)) {
          expect(tableByName.get(c[1])?.columns.map((x) => x.name), `${page}/${v}`).toContain(c[2]);
        }
      }
    }
  });
});

describe("model guide matches the starter", () => {
  it("loads exactly the starter's tables", () => {
    const section = guideSection("2. Load these views");
    const listed = [...section.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]);
    expect(listed.sort()).toEqual(tables.map((t) => t.name).sort());
  });

  it("lists exactly the starter's relationships", () => {
    const section = guide.slice(guide.indexOf("<!-- relationships:start -->"), guide.indexOf("<!-- relationships:end -->"));
    const rows = [...section.matchAll(/^\| `([a-z_]+)\[([a-z_]+)\]` \| `([a-z_]+)\[([a-z_]+)\]` \| ([^|]+) \| ([^|]+) \| ([^|]+) \|$/gm)].map((m) => ({
      from: `${m[1]}.${m[2]}`,
      to: `${m[3]}.${m[4]}`,
      oneToOne: m[5].trim() === "One to one",
      both: m[6].trim() === "Both",
      active: m[7].trim() === "Yes",
    }));
    const key = (r: { from: string; to: string }) => `${r.from}->${r.to}`;
    const sort = <T extends { from: string; to: string }>(list: T[]) => [...list].sort((a, b) => key(a).localeCompare(key(b)));
    expect(rows.length).toBeGreaterThan(0);
    expect(sort(rows)).toEqual(sort(relationships.map((r) => ({ from: r.from, to: r.to, oneToOne: r.oneToOne, both: r.both, active: r.active }))));
  });

  it("documents every measure, with the starter's DAX, and nothing else", () => {
    const section = guide.slice(guide.indexOf("<!-- measures:start"), guide.indexOf("<!-- measures:end -->"));
    const documented = [...section.matchAll(/^### (.+)\n\n[^\n]*\n\n```dax\n([^\n]+) =\n([\s\S]*?)\n```/gm)].map((m) => ({
      heading: m[1],
      name: m[2],
      // Guide DAX is indented four spaces under the name.
      expression: m[3]
        .split("\n")
        .map((l) => l.replace(/^ {4}/, ""))
        .join("\n")
        .trim(),
    }));
    for (const d of documented) expect(d.heading).toBe(d.name);
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    expect(documented.map(({ name, expression }) => ({ name, expression })).sort(byName)).toEqual(
      measures.map(({ name, expression }) => ({ name, expression })).sort(byName),
    );
  });

  it("quotes each measure's current definition from lib/reports/metrics.ts", () => {
    const section = guide.slice(guide.indexOf("<!-- measures:start"), guide.indexOf("<!-- measures:end -->"));
    const quoted = [...section.matchAll(/^Reports page definition \(`([a-z_0-9]+)`\): (.+)$/gm)];
    expect(quoted.length).toBeGreaterThan(0);
    for (const [, id, text] of quoted) {
      expect(METRICS[id as MetricId], id).toBeDefined();
      expect(text).toBe(METRICS[id as MetricId].definition);
    }
  });
});
