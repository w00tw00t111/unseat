import { describe, expect, it } from "vitest";
import { decideThread, ticketNumberFromSubject, withSubjectToken, type ThreadLookups } from "./threading";

function lookups(opts: { byMessageId?: Record<string, string>; byNumber?: Record<number, { ticketId: string; participants: string[] }> }): ThreadLookups {
  return {
    async findTicketByMessageIds(ids) {
      for (const id of ids) if (opts.byMessageId?.[id]) return opts.byMessageId[id];
      return null;
    },
    async findTicketByNumber(n) {
      return opts.byNumber?.[n] ?? null;
    },
  };
}

describe("subject token", () => {
  it("reads and writes [#123]", () => {
    expect(ticketNumberFromSubject("Re: VPN down [#123]")).toBe(123);
    expect(ticketNumberFromSubject("Order #123")).toBeNull();
    expect(withSubjectToken("Re: VPN down [#123]", 123)).toBe("Re: VPN down [#123]");
    expect(withSubjectToken("VPN down", 7)).toBe("VPN down [#7]");
    expect(withSubjectToken("", 7)).toBe("(no subject) [#7]");
  });
});

describe("decideThread", () => {
  const ticket = { ticketId: "t1", participants: ["ann@acme.example"] };

  it("matches In-Reply-To / References first", async () => {
    const result = await decideThread(
      { replyToIds: ["<x@y>", "<sent@unseat>"], subject: "Re: other [#99]", fromAddress: "ann@acme.example" },
      lookups({ byMessageId: { "<sent@unseat>": "t1" }, byNumber: { 99: { ticketId: "t99", participants: ["ann@acme.example"] } } }),
    );
    expect(result).toEqual({ kind: "existing", ticketId: "t1", matchedBy: "headers" });
  });

  it("falls back to the subject token for a participant", async () => {
    const result = await decideThread(
      { replyToIds: ["<unknown@y>"], subject: "Re: VPN [#5]", fromAddress: "Ann@Acme.example" },
      lookups({ byNumber: { 5: ticket } }),
    );
    expect(result).toEqual({ kind: "existing", ticketId: "t1", matchedBy: "subject" });
  });

  it("starts a new ticket when a stranger uses someone else's token", async () => {
    const result = await decideThread(
      { replyToIds: [], subject: "Re: VPN [#5]", fromAddress: "mallory@evil.example" },
      lookups({ byNumber: { 5: ticket } }),
    );
    expect(result).toEqual({ kind: "new" });
  });

  it("starts a new ticket when nothing matches", async () => {
    expect(await decideThread({ replyToIds: [], subject: "Help", fromAddress: "a@b.example" }, lookups({}))).toEqual({ kind: "new" });
    expect(await decideThread({ replyToIds: [], subject: "Re: [#404]", fromAddress: "a@b.example" }, lookups({}))).toEqual({ kind: "new" });
  });
});
