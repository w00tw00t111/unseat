import { generateText, Output } from "ai";
import { describe, expect, it } from "vitest";
import { mockProvider } from "./mock-provider";
import { answerPrompt, triagePrompt } from "./prompts";
import { AnswerOutput, TriageOutput } from "./schemas";

const model = mockProvider.model("mock-model");

describe("mock provider", () => {
  it("triages a broken laptop as hardware and fills a matching dropdown", async () => {
    const p = triagePrompt({
      subject: "My laptop screen is cracked",
      body: "I dropped my laptop and the screen is cracked. I can't work.",
      fields: [{ key: "device_type", label: "Device type", description: null, type: "dropdown", options: [{ value: "Laptop", label: "Laptop" }, { value: "Desktop", label: "Desktop" }] }],
      previousSubjects: [],
    });
    const { output, usage } = await generateText({ model, output: Output.object({ schema: TriageOutput }), ...p });
    expect(output.category).toBe("Hardware");
    expect(output.priority).toBe("high");
    expect(output.custom).toEqual([{ key: "device_type", value: "Laptop" }]);
    expect(usage.inputTokens).toBeGreaterThan(0);
  });

  it("answers a how-to question citing the provided article", async () => {
    const p = answerPrompt({
      subject: "How do I reset my password?",
      thread: [{ direction: "in", authorType: "requester", bodyText: "How do I reset my password?" }],
      articles: [{ id: "a1", title: "Reset your password", body: "1. Go to the portal\n2. Click Forgot password" }],
    });
    const { output } = await generateText({ model, output: Output.object({ schema: AnswerOutput }), ...p });
    expect(output.decision).toBe("answer");
    expect(output.cited_article_ids).toEqual(["a1"]);
    expect(output.confidence).toBeGreaterThanOrEqual(0.8);
  });

  it("hands off when no article matched", async () => {
    const p = answerPrompt({ subject: "Odd", thread: [{ direction: "in", authorType: "requester", bodyText: "Something odd" }], articles: [] });
    const { output } = await generateText({ model, output: Output.object({ schema: AnswerOutput }), ...p });
    expect(output.decision).toBe("handoff");
  });
});
