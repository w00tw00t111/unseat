import { describe, expect, it } from "vitest";
import { connectionDetails } from "./connection";

describe("connectionDetails", () => {
  it("prefers the unpooled URL and never returns the app's user or password", () => {
    const d = connectionDetails(
      {
        DATABASE_URL: "postgres://app:secret@ep-cool-123-pooler.eu-west-2.aws.neon.tech/neondb?sslmode=require",
        DATABASE_URL_UNPOOLED: "postgres://app:secret@ep-cool-123.eu-west-2.aws.neon.tech/neondb?sslmode=require",
      },
      "neondb",
      "unseat_reporting",
    );
    expect(d).toEqual({
      host: "ep-cool-123.eu-west-2.aws.neon.tech",
      port: 5432,
      server: "ep-cool-123.eu-west-2.aws.neon.tech:5432",
      database: "neondb",
      user: "unseat_reporting",
      sslRequired: true,
      hostIsInternal: false,
    });
    expect(JSON.stringify(d)).not.toMatch(/secret|app@/);
  });

  it("strips Neon's -pooler when only the pooled URL is set", () => {
    const d = connectionDetails({ DATABASE_URL: "postgres://a:b@ep-x-pooler.us-east-2.aws.neon.tech/db" }, "db", "r");
    expect(d?.host).toBe("ep-x.us-east-2.aws.neon.tech");
  });

  it("flags Docker service names and localhost as internal, without SSL", () => {
    const docker = connectionDetails({ DATABASE_URL: "postgres://u:p@db:5432/unseat" }, "unseat", "r");
    expect(docker).toMatchObject({ host: "db", hostIsInternal: true, sslRequired: false });
    const local = connectionDetails({ DATABASE_URL: "postgres://u:p@localhost:5433/unseat" }, "unseat", "r");
    expect(local).toMatchObject({ port: 5433, server: "localhost:5433", hostIsInternal: true, sslRequired: false });
  });

  it("respects sslmode=disable on a remote host", () => {
    const d = connectionDetails({ DATABASE_URL: "postgres://u:p@pg.example.com/unseat?sslmode=disable" }, "unseat", "r");
    expect(d?.sslRequired).toBe(false);
  });

  it("returns null without a usable URL", () => {
    expect(connectionDetails({}, "x", "r")).toBeNull();
    expect(connectionDetails({ DATABASE_URL: "not a url" }, "x", "r")).toBeNull();
  });
});
