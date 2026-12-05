import { describe, expect, it } from "vitest";
import { toEmailText } from "./plain-text";

describe("toEmailText", () => {
  it("strips emphasis, code and heading marks but keeps lists and line breaks", () => {
    const md = "## Steps\n\n1. Go to **Settings > Security**.\n2. Click `Reset`.\n* Use _any_ browser.\n\n\n\nThanks";
    expect(toEmailText(md)).toBe("Steps\n\n1. Go to Settings > Security.\n2. Click Reset.\n- Use any browser.\n\nThanks");
  });

  it("writes links as 'text (url)', and a bare link once", () => {
    expect(toEmailText("See [our guide](https://help.acme.example/help/a1).")).toBe("See our guide (https://help.acme.example/help/a1).");
    expect(toEmailText("[https://x.example](https://x.example)")).toBe("https://x.example");
  });

  it("leaves snake_case words and plain asterisks in sentences alone", () => {
    expect(toEmailText("Set device_type to 5 * 2 items")).toBe("Set device_type to 5 * 2 items");
  });
});
