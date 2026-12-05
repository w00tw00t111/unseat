import { describe, expect, it } from "vitest";
import { autoSubmittedFor, detectAutoReply } from "./auto-reply";

const person = { headers: {}, subject: "My laptop won't start", fromAddress: "ann@acme.example" };

describe("detectAutoReply", () => {
  it("lets a normal email through", () => {
    expect(detectAutoReply(person)).toBeNull();
    expect(detectAutoReply({ ...person, headers: { "auto-submitted": "no" } })).toBeNull();
  });

  it("drops Auto-Submitted mail (RFC 3834)", () => {
    expect(detectAutoReply({ ...person, headers: { "auto-submitted": "auto-replied" } })).toMatch(/Auto-Submitted/);
    expect(detectAutoReply({ ...person, headers: { "auto-submitted": "auto-generated" } })).toMatch(/Auto-Submitted/);
  });

  it("drops bulk, junk and list precedence", () => {
    for (const value of ["bulk", "junk", "list", "Bulk"]) {
      expect(detectAutoReply({ ...person, headers: { precedence: value } })).toMatch(/Precedence/);
    }
  });

  it("drops out-of-office subjects in common clients and languages", () => {
    for (const subject of [
      "Automatic reply: VPN down [#12]",
      "Out of Office: back Monday",
      "Auto-Reply: thanks",
      "Abwesenheitsnotiz: Urlaub",
      "Réponse automatique : absent",
      "Undeliverable: Your ticket",
    ]) {
      expect(detectAutoReply({ ...person, subject })).not.toBeNull();
    }
  });

  it("drops bounces and legacy autoresponder headers", () => {
    expect(detectAutoReply({ ...person, fromAddress: "MAILER-DAEMON@mx.example" })).not.toBeNull();
    expect(detectAutoReply({ ...person, headers: { "x-autoreply": "yes" } })).not.toBeNull();
    expect(detectAutoReply({ ...person, headers: { "content-type": "multipart/report; report-type=delivery-status" } })).not.toBeNull();
  });

  it("keeps mail from noreply senders (monitoring alerts still need tickets)", () => {
    expect(detectAutoReply({ ...person, fromAddress: "noreply@monitor.example" })).toBeNull();
  });

  it("does not drop subjects that merely mention the office", () => {
    expect(detectAutoReply({ ...person, subject: "Printer in the office is out of toner" })).toBeNull();
  });
});

describe("autoSubmittedFor", () => {
  it("marks system and AI replies as automatic, never a person's", () => {
    expect(autoSubmittedFor("system")).toBe("auto-replied");
    expect(autoSubmittedFor("ai")).toBe("auto-replied");
    expect(autoSubmittedFor("agent")).toBeUndefined();
    expect(autoSubmittedFor("requester")).toBeUndefined();
  });
});
