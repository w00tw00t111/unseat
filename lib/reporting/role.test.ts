import { describe, expect, it } from "vitest";
import {
  LEGACY_REPORTING_ROLE,
  PLACEHOLDER_PASSWORD,
  assertRoleName,
  fallbackSql,
  grantBaseSql,
  grantPiiSql,
  quoteIdent,
  reportingRoleName,
  revokeAllSql,
  revokePiiSql,
  safetyRailsSql,
} from "./role";

const R = "unseat_reporting_unseat";

describe("reportingRoleName", () => {
  it("is one role per database", () => {
    expect(reportingRoleName("unseat")).toBe("unseat_reporting_unseat");
    expect(reportingRoleName("neondb")).toBe("unseat_reporting_neondb");
    expect(reportingRoleName("client_a")).not.toBe(reportingRoleName("client_b"));
  });

  it("cleans awkward names and adds a hash so cleaned names can't collide", () => {
    const dashed = reportingRoleName("Acme-IT");
    const plain = reportingRoleName("acme_it");
    expect(dashed).toMatch(/^unseat_reporting_acme_it_[0-9a-f]{8}$/);
    expect(plain).toBe("unseat_reporting_acme_it");
    expect(dashed).not.toBe(plain);
    expect(reportingRoleName("acme-it")).not.toBe(dashed);
    expect(reportingRoleName('x"; drop role postgres; --')).toMatch(/^unseat_reporting_x___drop_role_postgres_____[0-9a-f]{8}$/);
  });

  it("fits Postgres's 63 characters, with a stable hash when shortened", () => {
    const longA = "a".repeat(80);
    const longB = "a".repeat(79) + "b";
    const a = reportingRoleName(longA);
    expect(a).toHaveLength(63);
    expect(a).toBe(reportingRoleName(longA));
    expect(reportingRoleName(longB)).toHaveLength(63);
    expect(reportingRoleName(longB)).not.toBe(a);
    // Exactly at the limit stays as it is.
    const fits = "d".repeat(63 - "unseat_reporting_".length);
    expect(reportingRoleName(fits)).toBe(`unseat_reporting_${fits}`);
  });

  it("always yields a valid role name", () => {
    for (const db of ["unseat", "Acme-IT", "ünïcødé", "1st", "a".repeat(100), "with space"]) {
      expect(assertRoleName(reportingRoleName(db))).toBeTruthy();
    }
    expect(() => reportingRoleName("")).toThrow();
  });
});

describe("reporting role SQL", () => {
  it("grants connect and the reporting views, including views added later", () => {
    expect(grantBaseSql("unseat", R)).toEqual([
      `grant connect on database "unseat" to "${R}"`,
      `grant usage on schema reporting to "${R}"`,
      `grant select on all tables in schema reporting to "${R}"`,
      `alter default privileges in schema reporting grant select on tables to "${R}"`,
    ]);
  });

  it("sets the safety rails", () => {
    expect(safetyRailsSql(R)).toEqual([
      `alter role "${R}" set default_transaction_read_only = on`,
      `alter role "${R}" set statement_timeout = '120s'`,
      `alter role "${R}" set jit = off`,
      `alter role "${R}" connection limit 10`,
    ]);
  });

  it("grants and revokes personal data as mirror images", () => {
    expect(grantPiiSql(R)).toEqual([
      `grant usage on schema reporting_pii to "${R}"`,
      `grant select on all tables in schema reporting_pii to "${R}"`,
      `alter default privileges in schema reporting_pii grant select on tables to "${R}"`,
    ]);
    expect(revokePiiSql(R)).toEqual([
      `alter default privileges in schema reporting_pii revoke select on tables from "${R}"`,
      `revoke select on all tables in schema reporting_pii from "${R}"`,
      `revoke usage on schema reporting_pii from "${R}"`,
    ]);
  });

  it("revokes everything a drop role needs gone, connect last", () => {
    const all = revokeAllSql("unseat", R);
    expect(all.slice(0, 3)).toEqual(revokePiiSql(R));
    expect(all).toContain(`alter default privileges in schema reporting revoke select on tables from "${R}"`);
    expect(all.at(-1)).toBe(`revoke connect on database "unseat" from "${R}"`);
  });

  it("quotes awkward database names instead of trusting them", () => {
    expect(quoteIdent("my-db")).toBe('"my-db"');
    expect(quoteIdent('we"ird')).toBe('"we""ird"');
    expect(grantBaseSql('x"; drop table users; --', R)[0]).toBe(`grant connect on database "x""; drop table users; --" to "${R}"`);
    expect(() => quoteIdent("")).toThrow();
  });

  it("only takes plain lowercase role names", () => {
    expect(assertRoleName(LEGACY_REPORTING_ROLE)).toBe("unseat_reporting");
    expect(assertRoleName("unseat_reporting_ab12")).toBe("unseat_reporting_ab12");
    for (const bad of ["", "Upper", "has space", 'quo"te', "semi;colon", "1starts_with_digit", "a".repeat(64)]) {
      expect(() => assertRoleName(bad)).toThrow(/valid role name/);
    }
    expect(() => grantPiiSql("bad name")).toThrow();
  });
});

describe("fallbackSql", () => {
  it("is the same grants as the app, for this database's role, with personal data commented out", () => {
    const text = fallbackSql("my-db", "app_owner");
    const role = reportingRoleName("my-db");
    expect(text).toContain(`create role "${role}" login password '${PLACEHOLDER_PASSWORD}';`);
    for (const s of [...safetyRailsSql(role), ...grantBaseSql("my-db", role, "app_owner")]) expect(text).toContain(`\n${s};`);
    for (const s of grantPiiSql(role, "app_owner")) expect(text).toContain(`\n-- ${s};`);
    // Run by a server admin, default privileges must name the role that creates the views.
    expect(text).toContain(`alter default privileges for role "app_owner" in schema reporting grant select on tables to "${role}";`);
    expect(text).toContain('-- alter default privileges for role "app_owner" in schema reporting_pii grant select');
    expect(text).not.toContain(`"${LEGACY_REPORTING_ROLE}"`);
  });
});
