// Placeholder fallbacks, first names and escaping (canned responses use all three).

import { describe, expect, it } from "vitest";
import { renderTemplate, type TemplateContext } from "./template";

const context: TemplateContext = {
  ticket: { number: 42, subject: "VPN <down>", status: "open", priority: "high", category: null },
  requester: { name: "Ann Marie Lee", email: "ann@acme-robotics.example" },
  custom: {},
  agent: { name: "Kim Agent", first_name: "Kim", email: "kim@acme-robotics.example" },
};

describe("renderTemplate fallbacks", () => {
  it("uses the value when there is one, the fallback when there isn't", () => {
    expect(renderTemplate('Hi {{requester.first_name | "there"}}', context)).toBe("Hi Ann");
    const noName = { ...context, requester: { name: null, email: "x@acme-robotics.example" } };
    expect(renderTemplate('Hi {{requester.first_name | "there"}}', noName)).toBe("Hi there");
    expect(renderTemplate("Hi {{ requester.first_name|'friend' }}", noName)).toBe("Hi friend");
    // Saved HTML may encode the quotes.
    expect(renderTemplate("Hi {{requester.first_name | &quot;there&quot;}}", noName)).toBe("Hi there");
    // requester.name still falls back to the address, as before.
    expect(renderTemplate("{{requester.name}}", noName)).toBe("x@acme-robotics.example");
  });

  it("reports placeholders with no value and no fallback", () => {
    const missing: string[] = [];
    const out = renderTemplate('{{custom.asset}}|{{Ticket.Category}}|{{ticket.category | "none"}}', context, { onMissing: (p) => missing.push(p) });
    expect(out).toBe("||none");
    expect(missing).toEqual(["custom.asset", "ticket.category"]);
  });

  it("escapes values but not the fallback text staff wrote", () => {
    const escape = (v: string) => v.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    expect(renderTemplate("{{ticket.subject}} / {{agent.first_name}}", context, { escape })).toBe("VPN &lt;down&gt; / Kim");
  });

  it("leaves the agent empty for workflows, which have none", () => {
    const workflow: TemplateContext = { ...context, agent: undefined };
    expect(renderTemplate("[{{agent.name}}]", workflow)).toBe("[]");
  });
});
