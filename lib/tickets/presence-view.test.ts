import { describe, expect, it } from "vitest";
import {
  composerState,
  durationText,
  nameList,
  newerText,
  presenceSummary,
  writingAlongside,
  WRITING_IDLE_MS,
  type PresencePerson,
  type PresenceState,
} from "./presence-view";

const person = (name: string, state: PresenceState = "viewing"): PresencePerson => ({ userId: `u-${name}`, name, state, since: "2026-12-07T10:00:00.000Z" });

describe("presenceSummary", () => {
  it("is muted with no label when you're the only one", () => {
    expect(presenceSummary([])).toEqual({ tone: "alone", label: "", title: "Only you have this ticket open" });
  });

  it("counts people who are only viewing", () => {
    expect(presenceSummary([person("Priya")])).toEqual({ tone: "viewing", label: "1", title: "Priya is viewing." });
    expect(presenceSummary([person("Priya"), person("Sam")])).toMatchObject({ tone: "viewing", label: "2", title: "Priya and Sam are viewing." });
  });

  it("names the writer, and writing wins over viewing", () => {
    expect(presenceSummary([person("Sam"), person("Priya", "replying")])).toEqual({
      tone: "writing",
      label: "Priya is replying",
      title: "Priya is replying. Sam is viewing.",
    });
    expect(presenceSummary([person("Priya", "noting")])).toMatchObject({ label: "Priya is writing a note", title: "Priya is writing a note." });
  });

  it("says what several writers are doing, and counts beyond two", () => {
    expect(presenceSummary([person("Priya", "replying"), person("Sam", "replying")]).label).toBe("Priya and Sam are replying");
    expect(presenceSummary([person("Priya", "replying"), person("Sam", "noting")]).label).toBe("Priya and Sam are writing");
    expect(presenceSummary([person("A", "replying"), person("B", "noting"), person("C", "replying")]).label).toBe("3 people are writing");
  });
});

describe("nameList", () => {
  it("joins names in plain English", () => {
    expect(nameList(["Priya"])).toBe("Priya");
    expect(nameList(["Priya", "Sam", "Lee"])).toBe("Priya, Sam and Lee");
    expect(nameList(["Priya", "Sam", "Lee", "Ann", "Bo"])).toBe("Priya, Sam and 3 others");
  });
});

describe("writingAlongside", () => {
  it("only speaks up while you are writing and someone else is too", () => {
    const others = [person("Sam"), person("Priya", "replying")];
    expect(writingAlongside(others, "viewing")).toBeNull();
    expect(writingAlongside([person("Sam")], "replying")).toBeNull();
    expect(writingAlongside(others, "replying")).toBe("Priya is writing a reply too");
    expect(writingAlongside([person("Priya", "noting")], "replying")).toBe("Priya is writing a note too");
    expect(writingAlongside([person("Priya", "replying"), person("Sam", "noting")], "noting")).toBe("Priya and Sam are writing too");
  });
});

describe("newerText and durationText", () => {
  const now = "2026-12-07T10:05:00.000Z";
  it("says who wrote what, and when", () => {
    expect(newerText({ messageId: "m", authorName: "Priya", kind: "reply", at: "2026-12-07T10:04:00.000Z", count: 1 }, now)).toBe("Priya replied 1 min ago");
    expect(newerText({ messageId: "m", authorName: "Priya", kind: "note", at: "2026-12-07T10:04:50.000Z", count: 1 }, now)).toBe("Priya added a note just now");
    expect(newerText({ messageId: "m", authorName: "Quinn", kind: "requester", at: "2026-12-07T10:00:00.000Z", count: 3 }, now)).toBe(
      "Quinn wrote 5 min ago (and 2 more)",
    );
  });

  it("reads durations from the server's clock, never negative", () => {
    expect(durationText("2026-12-07T10:05:30.000Z", now)).toBe("just now");
    expect(durationText("2026-12-07T08:00:00.000Z", now)).toBe("2 h");
  });
});

describe("composerState", () => {
  it("is writing only with text in the box and a recent keystroke", () => {
    expect(composerState("reply", true, 1_000, 2_000)).toBe("replying");
    expect(composerState("note", true, 1_000, 2_000)).toBe("noting");
    expect(composerState("reply", false, 1_000, 2_000)).toBe("viewing");
    expect(composerState("reply", true, null, 2_000)).toBe("viewing");
    expect(composerState("reply", true, 0, WRITING_IDLE_MS)).toBe("viewing");
  });
});
