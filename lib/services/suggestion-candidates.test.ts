// The candidate SQL for the AI "related" step, compiled without a database.

import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { candidateQuery, MAX_CANDIDATES, organizationDomain, searchQueryText } from "./suggestion-candidates";

const dialect = new PgDialect();
const TICKET = "11111111-1111-4111-8111-111111111111";
const REQUESTER = "22222222-2222-4222-8222-222222222222";
const TEAM = "33333333-3333-4333-8333-333333333333";

function compile(overrides: Partial<Parameters<typeof candidateQuery>[0]> = {}) {
  const query = dialect.sqlToQuery(
    candidateQuery({ ticketId: TICKET, ticketNumber: 105, requesterId: REQUESTER, domain: "acme-robotics.example", teamId: TEAM, queryText: "outlook or password", ...overrides }),
  );
  return { text: query.sql.replace(/\s+/g, " "), params: query.params };
}

describe("candidateQuery", () => {
  it("never offers confidential, runbook, closed, merged or newer tickets", () => {
    const { text } = compile();
    expect(text).toContain("not t.confidential");
    expect(text).toContain("t.runbook_id is null");
    expect(text).toContain("t.status <> 'closed'");
    expect(text).toContain("t.merged_into_id is null");
    expect(text).toMatch(/t\.number < \$\d+/);
  });

  it("keeps candidates inside the new ticket's department subtree", () => {
    const { text, params } = compile();
    expect(text).toContain("t.team_id in (with recursive scope");
    expect(params).toContain(TEAM);
    expect(compile({ teamId: null }).text).toContain("t.team_id is null");
  });

  it("matches the same requester for 14 days, the same domain for 3 days with full-text search", () => {
    const { text, params } = compile();
    expect(text).toMatch(/t\.requester_id = \$\d+::uuid and t\.created_at > now\(\) - make_interval\(days => \$\d+\)/);
    expect(text).toContain("websearch_to_tsquery('english', $");
    expect(text).toContain("t.search @@");
    expect(params).toEqual(expect.arrayContaining([14, 3, "acme-robotics.example", "outlook or password"]));
  });

  it("drops the domain rule for a personal mailbox or an empty query", () => {
    expect(compile({ domain: null }).text).not.toContain("websearch_to_tsquery");
    expect(compile({ queryText: "" }).text).not.toContain("websearch_to_tsquery");
  });

  it("skips linked pairs and pairs already suggested or dismissed, caps at 8, newest first", () => {
    const { text, params } = compile();
    expect(text).toContain("from ticket_links l");
    expect(text).toContain("a.result->>'pairKey'");
    expect(text).toContain("a.payload->>'pairKey'");
    expect(text).toMatch(/order by t\.created_at desc, t\.number desc limit \$\d+$/);
    expect(params.at(-1)).toBe(MAX_CANDIDATES);
  });
});

describe("searchQueryText and organizationDomain", () => {
  it("joins distinct words with or, and strips anything that could be search syntax", () => {
    expect(searchQueryText("Outlook keeps asking for password", 'Outlook "password" -prompt or')).toBe("outlook or keeps or asking or for or password or prompt");
    expect(searchQueryText(null, "")).toBe("");
  });

  it("caps the query at 12 words", () => {
    expect(searchQueryText(Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ")).split(" or ")).toHaveLength(12);
  });

  it("ignores personal mailbox domains", () => {
    expect(organizationDomain("jo@Acme-Robotics.example")).toBe("acme-robotics.example");
    expect(organizationDomain("jo@gmail.com")).toBeNull();
    expect(organizationDomain("broken")).toBeNull();
  });
});
