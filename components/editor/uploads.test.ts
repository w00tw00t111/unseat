// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES, MAX_MESSAGE_BYTES } from "@/lib/attachments/rules";
import { markdownToEditorHtml } from "./rich-reply";
import { fileProblem, isInlineImage } from "./uploads";

describe("fileProblem: the browser's early check", () => {
  const pdf = (size: number) => ({ name: "report.pdf", type: "application/pdf", size });

  it("accepts a file within the limits", () => {
    expect(fileProblem(pdf(1000), 0)).toBeNull();
  });

  it("refuses files that can run code, by name or type", () => {
    expect(fileProblem({ name: "setup.exe", type: "application/octet-stream", size: 10 }, 0)).toMatch(/setup\.exe can run code/);
    expect(fileProblem({ name: "page", type: "text/html", size: 10 }, 0)).toMatch(/can run code/);
  });

  it("refuses a file over the per-file limit, and one that would overfill the message", () => {
    expect(fileProblem(pdf(MAX_FILE_BYTES + 1), 0)).toMatch(/Files can be up to 10 MB/);
    expect(fileProblem(pdf(5 * 1024 * 1024), MAX_MESSAGE_BYTES - 1024)).toMatch(/past 25 MB/);
  });
});

describe("isInlineImage", () => {
  it("puts photos and screenshots in the text, never SVG", () => {
    expect(isInlineImage({ type: "image/png" })).toBe(true);
    expect(isInlineImage({ type: "image/webp" })).toBe(true);
    expect(isInlineImage({ type: "image/svg+xml" })).toBe(false);
    expect(isInlineImage({ type: "application/pdf" })).toBe(false);
  });
});

describe("markdownToEditorHtml: loading an AI draft", () => {
  it("turns the draft's Markdown into the editor's tags", () => {
    const html = markdownToEditorHtml("## Next steps\n\nHi **Priya**,\n\n1. Restart\n2. Run `ipconfig /release`\n\nSee [the guide](https://help.example/vpn).");
    expect(html).toContain("<p><strong>Next steps</strong></p>");
    expect(html).toContain("<strong>Priya</strong>");
    expect(html).toMatch(/<ol>\s*<li>Restart<\/li>\s*<li>Run <code>ipconfig \/release<\/code><\/li>\s*<\/ol>/);
    expect(html).toContain('<a href="https://help.example/vpn">the guide</a>');
  });

  it("shows HTML typed into the draft as text, never as tags", () => {
    expect(markdownToEditorHtml("<img src=x onerror=alert(1)>")).not.toContain("<img");
  });
});
