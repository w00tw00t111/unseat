import { describe, expect, it } from "vitest";
import { decideThread, replyIdsInOrder, ticketNumberFromSubject, withSubjectToken, type ThreadLookups } from "./threading";

type Ticket = { ticketId: string; participants: string[] };

/** Fake lookups. `mergedInto` maps a merged ticket id to its primary and its own number. */
function lookups(opts: {
  byMessageId?: Record<string, string>;
  byNumber?: Record<number, Ticket>;
  mergedInto?: Record<string, { primary: string; number: number }>;
}): ThreadLookups {
  return {
    // Same contract as the database lookup: the first id in list order that matches wins.
    async findTicketByMessageIds(ids) {
      for (const id of ids) if (opts.byMessageId?.[id]) return opts.byMessageId[id];
      return null;
    },
    async findTicketByNumber(n) {
      return opts.byNumber?.[n] ?? null;
    },
    async resolveMerged(ticketId) {
      const merged = opts.mergedInto?.[ticketId];
      return merged ? { ticketId: merged.primary, mergedFromNumber: merged.number } : { ticketId, mergedFromNumber: null };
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

describe("replyIdsInOrder", () => {
  it("puts In-Reply-To first, then References newest first, without repeats", () => {
    expect(replyIdsInOrder("<c@x>", ["<a@x>", "<b@x>", "<c@x>"])).toEqual(["<c@x>", "<b@x>", "<a@x>"]);
    expect(replyIdsInOrder(null, ["<a@x>", "<b@x>"])).toEqual(["<b@x>", "<a@x>"]);
    expect(replyIdsInOrder(null, [])).toEqual([]);
  });

  it("does not change the caller's References array", () => {
    const refs = ["<a@x>", "<b@x>"];
    replyIdsInOrder(null, refs);
    expect(refs).toEqual(["<a@x>", "<b@x>"]);
  });
});

describe("decideThread", () => {
  const ticket = { ticketId: "t1", participants: ["ann@acme.example"] };

  it("matches In-Reply-To / References first", async () => {
    const result = await decideThread(
      { replyToIds: ["<x@y>", "<sent@unseat>"], subject: "Re: other [#99]", fromAddress: "ann@acme.example" },
      lookups({ byMessageId: { "<sent@unseat>": "t1" }, byNumber: { 99: { ticketId: "t99", participants: ["ann@acme.example"] } } }),
    );
    expect(result).toEqual({ kind: "existing", ticketId: "t1", matchedBy: "headers", redirectedFrom: null });
  });

  it("picks the newest Reference when the thread spans two tickets (after a split)", async () => {
    // <old> stayed on the original ticket; <new> was moved to the split-off ticket.
    const byMessageId = { "<old@x>": "original", "<new@x>": "split-off" };
    const replyToIds = replyIdsInOrder(null, ["<old@x>", "<new@x>"]);
    const result = await decideThread({ replyToIds, subject: "Re: VPN", fromAddress: "ann@acme.example" }, lookups({ byMessageId }));
    expect(result).toMatchObject({ kind: "existing", ticketId: "split-off" });

    // In-Reply-To beats every Reference.
    const answering = replyIdsInOrder("<old@x>", ["<old@x>", "<new@x>"]);
    expect(await decideThread({ replyToIds: answering, subject: "Re: VPN", fromAddress: "ann@acme.example" }, lookups({ byMessageId }))).toMatchObject({
      ticketId: "original",
    });
  });

  it("falls back to the subject token for a participant", async () => {
    const result = await decideThread(
      { replyToIds: ["<unknown@y>"], subject: "Re: VPN [#5]", fromAddress: "Ann@Acme.example" },
      lookups({ byNumber: { 5: ticket } }),
    );
    expect(result).toEqual({ kind: "existing", ticketId: "t1", matchedBy: "subject", redirectedFrom: null });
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

  describe("a merged ticket", () => {
    const mergedInto = { "t102": { primary: "t100", number: 102 } };

    it("sends a header match on to the primary", async () => {
      const result = await decideThread(
        { replyToIds: ["<ack-102@unseat>"], subject: "Re: Printer offline [#102]", fromAddress: "ann@acme.example" },
        lookups({ byMessageId: { "<ack-102@unseat>": "t102" }, mergedInto }),
      );
      expect(result).toEqual({ kind: "existing", ticketId: "t100", matchedBy: "headers", redirectedFrom: 102 });
    });

    it("sends a reply to an agent notification for the merged ticket on to the primary", async () => {
      // Intake adds the notification's Message-ID (found by its reply token) to the list.
      const result = await decideThread(
        { replyToIds: ["<unseat-n-102-abc@acme.example>"], subject: "Re: [#102]", fromAddress: "kim@acme.example" },
        lookups({ byMessageId: { "<unseat-n-102-abc@acme.example>": "t102" }, mergedInto }),
      );
      expect(result).toMatchObject({ ticketId: "t100", redirectedFrom: 102 });
    });

    it("sends a subject token match from a participant on to the primary", async () => {
      const result = await decideThread(
        { replyToIds: [], subject: "Re: Printer offline [#102]", fromAddress: "ann@acme.example" },
        lookups({ byNumber: { 102: { ticketId: "t102", participants: ["ann@acme.example"] } }, mergedInto }),
      );
      expect(result).toEqual({ kind: "existing", ticketId: "t100", matchedBy: "subject", redirectedFrom: 102 });
    });

    it("still refuses a stranger's subject token", async () => {
      const result = await decideThread(
        { replyToIds: [], subject: "Re: [#102]", fromAddress: "mallory@evil.example" },
        lookups({ byNumber: { 102: { ticketId: "t102", participants: ["ann@acme.example"] } }, mergedInto }),
      );
      expect(result).toEqual({ kind: "new" });
    });
  });
});
