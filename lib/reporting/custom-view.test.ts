import { describe, expect, it } from "vitest";
import { buildTicketCustomViewSql, ticketCustomHash, type CustomViewField } from "./custom-view";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute));

// One field of every type, created a minute apart.
const ALL: CustomViewField[] = [
  { id: "00000000-0000-4000-8000-000000000001", key: "asset_tag", type: "text", sensitive: false, createdAt: at(0) },
  { id: "00000000-0000-4000-8000-000000000002", key: "notes", type: "paragraph", sensitive: true, createdAt: at(1) },
  { id: "00000000-0000-4000-8000-000000000003", key: "seats", type: "number", sensitive: false, createdAt: at(2) },
  { id: "00000000-0000-4000-8000-000000000004", key: "cost", type: "decimal", sensitive: false, createdAt: at(3) },
  { id: "00000000-0000-4000-8000-000000000005", key: "vip", type: "checkbox", sensitive: false, createdAt: at(4) },
  { id: "00000000-0000-4000-8000-000000000006", key: "due", type: "date", sensitive: false, createdAt: at(5) },
  { id: "00000000-0000-4000-8000-000000000007", key: "device", type: "dropdown", sensitive: false, createdAt: at(6) },
  { id: "00000000-0000-4000-8000-000000000008", key: "apps", type: "multiselect", sensitive: false, createdAt: at(7) },
  { id: "00000000-0000-4000-8000-000000000009", key: "link", type: "url", sensitive: false, createdAt: at(8) },
  { id: "00000000-0000-4000-8000-00000000000a", key: "owner", type: "agent", sensitive: false, createdAt: at(9) },
];

describe("buildTicketCustomViewSql", () => {
  it("makes both views with just the ticket columns when there are no fields", () => {
    const built = buildTicketCustomViewSql([]);
    expect(built.columns).toEqual([]);
    expect(built.statements).toMatchSnapshot();
  });

  it("adds typed columns for every field type", () => {
    const built = buildTicketCustomViewSql(ALL);
    expect(built.columns.map((c) => `${c.name} ${c.type}`)).toEqual([
      "cf_asset_tag text",
      "cf_notes text",
      "cf_seats bigint",
      "cf_cost numeric",
      "cf_vip boolean",
      "cf_due date",
      "cf_device text",
      "cf_device_label text",
      "cf_apps text",
      "cf_link text",
      "cf_owner uuid",
      "cf_owner_name text",
    ]);
    expect(built.statements).toMatchSnapshot();
  });

  it("orders columns by creation, never by display position or input order", () => {
    const shuffled = [ALL[3], ALL[0], ALL[9], ALL[1]];
    expect(buildTicketCustomViewSql(shuffled).columns.map((c) => c.name)).toEqual([
      "cf_asset_tag",
      "cf_notes",
      "cf_cost",
      "cf_owner",
      "cf_owner_name",
    ]);
    // Same creation time: the id decides, so the order is still fixed.
    const tie = [
      { ...ALL[0], id: "b", createdAt: at(0) },
      { ...ALL[2], id: "a", createdAt: at(0) },
    ];
    expect(buildTicketCustomViewSql(tie).columns.map((c) => c.name)).toEqual(["cf_seats", "cf_asset_tag"]);
  });

  it("nulls a sensitive field in the default view only, with the same columns and types", () => {
    const built = buildTicketCustomViewSql(ALL);
    const [plain, , pii] = built.statements;
    expect(plain).toContain("null::text as cf_notes");
    expect(pii).not.toContain("null::text as cf_notes");
    expect(pii).toContain("as cf_notes");

    const flipped = buildTicketCustomViewSql(ALL.map((f) => (f.key === "device" ? { ...f, sensitive: true } : f)));
    expect(flipped.columns).toEqual(built.columns);
    expect(flipped.statements[0]).toContain("null::text as cf_device,");
    expect(flipped.statements[0]).toContain("null::text as cf_device_label");
    expect(flipped.statements[2]).toBe(built.statements[2].replace(built.hash, flipped.hash));
    expect(flipped.hash).not.toBe(built.hash);
  });

  it("guards every cast so a bad stored value becomes null", () => {
    const sql = buildTicketCustomViewSql(ALL).statements[2];
    expect(sql).toContain("jsonb_typeof(t.custom -> 'seats') = 'number'");
    expect(sql).toContain("^-?[0-9]{1,18}$");
    expect(sql).toContain("jsonb_typeof(t.custom -> 'due') = 'string'");
    expect(sql).toContain("to_char((left(t.custom ->> 'due', 8) || '01')::date");
    expect(sql).toContain("jsonb_typeof(t.custom -> 'vip') = 'boolean'");
  });

  it("rejects keys that aren't plain slugs before they reach the SQL", () => {
    for (const key of ["Bad", "x'; drop table users; --", "1abc", "a-b", ""]) {
      expect(() => buildTicketCustomViewSql([{ ...ALL[0], key }])).toThrow(/isn't a valid key/);
    }
  });

  it("gives a clashing column a stable suffix instead of a duplicate", () => {
    const fields: CustomViewField[] = [
      { ...ALL[6], key: "a", createdAt: at(0) },
      { ...ALL[0], key: "a_label", createdAt: at(1) },
    ];
    expect(buildTicketCustomViewSql(fields).columns.map((c) => c.name)).toEqual(["cf_a", "cf_a_label", "cf_a_label_2"]);
  });

  it("keeps generated names within Postgres's 63-character limit", () => {
    const key = `a${"b".repeat(55)}`;
    const names = buildTicketCustomViewSql([
      { ...ALL[6], key, createdAt: at(0) },
      { ...ALL[6], id: "z", key: `${key}x`, createdAt: at(1) },
    ]).columns.map((c) => c.name);
    expect(names.every((n) => n.length <= 63)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });

  it("hashes keys, types, flags and order, and nothing else", () => {
    const base = ticketCustomHash(ALL);
    expect(ticketCustomHash([...ALL].reverse())).toBe(base); // input order doesn't matter, creation order does
    expect(ticketCustomHash(ALL.map((f, i) => (i === 0 ? { ...f, sensitive: true } : f)))).not.toBe(base);
    expect(ticketCustomHash(ALL.slice(1))).not.toBe(base);
    expect(ticketCustomHash(ALL.map((f, i) => (i === 0 ? { ...f, createdAt: at(30) } : f)))).not.toBe(base);
    expect(buildTicketCustomViewSql(ALL).comment).toBe(`unseat:fields:${base}`);
  });
});
