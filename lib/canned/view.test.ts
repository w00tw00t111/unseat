import { describe, expect, it } from "vitest";
import { applyFilter, categoriesInList, CURSOR_MARK, fitsMode, markCursor, scopeLabel, searchResponses, teamsInList, toShortcut, type CannedResponseDto } from "./view";

function r(over: Partial<CannedResponseDto>): CannedResponseDto {
  return {
    id: over.title ?? "x",
    title: "Untitled",
    category: null,
    shortcut: null,
    bodyHtml: "",
    bodyText: "",
    scope: "everyone",
    teamId: null,
    teamLabel: null,
    useFor: "both",
    useCount: 0,
    lastUsedAt: null,
    myLastUsedAt: null,
    suggested: false,
    ownerName: null,
    mine: false,
    archived: false,
    favorite: false,
    canEdit: false,
    updatedAt: "2026-12-01T00:00:00Z",
    ...over,
  };
}

const list = [
  r({ title: "Password reset", shortcut: "pw", category: "Accounts", bodyText: "Use the reset link", useCount: 3 }),
  r({ title: "VPN help", shortcut: "vpn", scope: "team", teamId: "t-it", teamLabel: "IT", useCount: 9, myLastUsedAt: "2026-12-05T00:00:00Z" }),
  r({ title: "My sign-off", scope: "personal", mine: true, favorite: true, useFor: "note", myLastUsedAt: "2026-12-06T00:00:00Z" }),
];

describe("canned response helpers", () => {
  it("searches every word across shortcut, title, category and text, best match first", () => {
    expect(searchResponses(list, "reset link").map((x) => x.title)).toEqual(["Password reset"]);
    expect(searchResponses(list, "/vpn")[0].title).toBe("VPN help");
    expect(searchResponses(list, "accounts").map((x) => x.title)).toEqual(["Password reset"]);
    // No query: favourites, then most used.
    expect(searchResponses(list, "").map((x) => x.title)).toEqual(["My sign-off", "VPN help", "Password reset"]);
  });

  it("filters by the picker's left column", () => {
    expect(applyFilter(list, "favorites").map((x) => x.title)).toEqual(["My sign-off"]);
    expect(applyFilter(list, "recent").map((x) => x.title)).toEqual(["My sign-off", "VPN help"]);
    expect(applyFilter(list, "mine").map((x) => x.title)).toEqual(["My sign-off"]);
    expect(applyFilter(list, "everyone").map((x) => x.title)).toEqual(["Password reset"]);
    expect(applyFilter(list, "team:t-it").map((x) => x.title)).toEqual(["VPN help"]);
    expect(teamsInList(list)).toEqual([{ id: "t-it", label: "IT" }]);
    expect(categoriesInList(list)).toEqual(["Accounts"]);
  });

  it("fits replies or notes, and labels the scope", () => {
    expect(fitsMode(list[2], "reply")).toBe(false);
    expect(fitsMode(list[2], "note")).toBe(true);
    expect(fitsMode(list[0], "reply")).toBe(true);
    expect(list.map(scopeLabel)).toEqual(["Everyone", "IT", "Personal"]);
  });

  it("marks only the first {{cursor}}", () => {
    expect(markCursor("<p>a {{cursor}} b {{ CURSOR }}</p>")).toBe(`<p>a ${CURSOR_MARK} b </p>`);
    expect(markCursor("<p>none</p>")).toBe("<p>none</p>");
  });

  it("turns typed shortcuts into slugs", () => {
    expect(toShortcut("Password Reset!")).toBe("password-reset");
    expect(toShortcut("  Café  ")).toBe("cafe");
  });
});
