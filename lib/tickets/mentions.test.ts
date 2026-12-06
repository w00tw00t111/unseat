import { describe, expect, it } from "vitest";
import { findMentions } from "./mentions";

const KIM = { id: "kim", name: "Kim Agent", email: "kim.views@acme-robotics.example" };
const KIMBERLY = { id: "kimberly", name: "Kim", email: "kimberly@acme-robotics.example" };
const OMAR = { id: "omar", name: "Omar Haddad", email: "omar@acme-robotics.example" };
const people = [KIM, KIMBERLY, OMAR];

describe("findMentions", () => {
  it("finds a full name, case-insensitively, and the email's local part", () => {
    expect(findMentions("@omar haddad can you look?", people)).toEqual(["omar"]);
    expect(findMentions("Looping in @kim.views.", people)).toEqual(["kim"]);
  });

  it("prefers the longest name", () => {
    expect(findMentions("@Kim Agent please check", people)).toEqual(["kim"]);
    expect(findMentions("@Kim please check", people)).toEqual(["kimberly"]);
  });

  it("needs a word boundary after the name", () => {
    expect(findMentions("@Omarx is not anyone", people)).toEqual([]);
  });

  it("ignores email addresses and repeats", () => {
    expect(findMentions("Write to omar@acme-robotics.example", people)).toEqual([]);
    expect(findMentions("@omar and again @Omar Haddad", people)).toEqual(["omar"]);
  });

  it("finds several people, at the start or after punctuation", () => {
    expect(findMentions("@omar,(@kim.views)", people).sort()).toEqual(["kim", "omar"]);
  });
});
