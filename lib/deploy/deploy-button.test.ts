import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEPLOY_STORES, REPO_URL, deployButtonUrl } from "./deploy-button";

describe("Deploy to Vercel button", () => {
  const url = new URL(deployButtonUrl());

  it("points at Vercel's clone flow for this repo", () => {
    expect(url.origin).toBe("https://vercel.com");
    expect(url.pathname).toBe("/new/clone");
    expect(url.searchParams.get("repository-url")).toBe(REPO_URL);
  });

  it("provisions Neon, Blob and Resend with valid JSON", () => {
    const stores = JSON.parse(url.searchParams.get("stores") ?? "[]");
    expect(stores).toEqual(DEPLOY_STORES);
    expect(stores.map((s: { integrationSlug?: string; type: string }) => s.integrationSlug ?? s.type)).toEqual([
      "neon",
      "blob",
      "resend",
    ]);
  });

  it("matches the button in the README exactly", () => {
    const readme = readFileSync("README.md", "utf8");
    const escaped = deployButtonUrl().replaceAll("&", "&amp;");
    expect(readme.includes(deployButtonUrl()) || readme.includes(escaped)).toBe(true);
  });
});
