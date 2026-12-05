import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const kb = vi.hoisted(() => ({ published: new Set<string>(), fail: false, calls: [] as string[][] }));
vi.mock("@/lib/services/kb", () => ({
  getPublishedByIds: async (_actor: unknown, ids: string[]) => {
    kb.calls.push(ids);
    if (kb.fail) throw new Error("connection refused");
    return ids.filter((id) => kb.published.has(id)).map((id) => ({ id }));
  },
}));

import { checkHelpArticle } from "./proxy-check";

const PUBLISHED = "7f347f92-1911-41a7-aeef-ed57dfd677c5";
const DRAFT = "1ade4cad-1990-4fed-afe3-90daa664c9c6";
const req = (path: string) => new NextRequest(new URL(path, "https://help.acme-robotics.example"));
const rewriteTarget = (res: Response | null) => res?.headers.get("x-middleware-rewrite") ?? null;

describe("checkHelpArticle", () => {
  beforeEach(() => {
    kb.published = new Set([PUBLISHED]);
    kb.fail = false;
    kb.calls = [];
  });

  it("lets a published article through", async () => {
    expect(await checkHelpArticle(req(`/help/${PUBLISHED}`))).toBeNull();
  });

  it("rewrites drafts, unknown ids and malformed ids to the same unmatched path (real 404)", async () => {
    const targets = await Promise.all(
      [`/help/${DRAFT}`, "/help/00000000-0000-4000-8000-000000000000", "/help/not-a-uuid", "/help/%E0%A4%A"].map(async (p) =>
        rewriteTarget(await checkHelpArticle(req(p))),
      ),
    );
    expect(new Set(targets)).toEqual(new Set(["https://help.acme-robotics.example/help/_/missing"]));
  });

  it("passes the proxy's cleaned request headers through the 404 rewrite", async () => {
    const headers = new Headers({ "x-unseat-client-ip": "203.0.113.7" });
    const res = await checkHelpArticle(req(`/help/${DRAFT}`), headers);
    expect(rewriteTarget(res)).toBe("https://help.acme-robotics.example/help/_/missing");
    expect(res?.headers.get("x-middleware-override-headers")).toContain("x-unseat-client-ip");
    expect(res?.headers.get("x-middleware-request-x-unseat-client-ip")).toBe("203.0.113.7");
  });

  it("carries on when the database fails, so the page shows its own state", async () => {
    kb.fail = true;
    expect(await checkHelpArticle(req(`/help/${PUBLISHED}`))).toBeNull();
  });

  it("ignores paths that aren't a single help article", async () => {
    for (const p of ["/kb", "/help", "/help/a/b", "/helpdesk/x"]) expect(await checkHelpArticle(req(p))).toBeNull();
    expect(kb.calls).toHaveLength(0);
  });
});
