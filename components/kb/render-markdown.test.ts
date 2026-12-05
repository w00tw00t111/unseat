import { describe, expect, it } from "vitest";
import { isSafeUrl, markdownToPlainText, renderMarkdown } from "./render-markdown";

describe("renderMarkdown", () => {
  it("renders headings, lists, emphasis and code", () => {
    const html = renderMarkdown(
      ["# Reset your password", "", "Go to **Settings** then *Security*.", "", "1. Open `portal`", "2. Click reset", "", "- one", "- two"].join("\n"),
    );
    expect(html).toContain("<h2>Reset your password</h2>");
    expect(html).toContain("<strong>Settings</strong>");
    expect(html).toContain("<em>Security</em>");
    expect(html).toContain("<ol><li>Open <code>portal</code></li><li>Click reset</li></ol>");
    expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
  });

  it("renders fenced code without formatting its contents", () => {
    const html = renderMarkdown("```\n**not bold** <b>\n```");
    expect(html).toBe("<pre><code>**not bold** &lt;b&gt;</code></pre>");
  });

  it("escapes raw HTML so scripts never run", () => {
    const html = renderMarkdown('<script>alert(1)</script>\n<img src=x onerror="alert(1)">');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
  });

  it("drops javascript: and data: links but keeps the text", () => {
    expect(renderMarkdown("[click](javascript:alert`1`)")).toBe("<p>click</p>");
    expect(renderMarkdown("[click](javascript:alert(1))")).not.toContain("href");
    expect(renderMarkdown("[x](data:text/html,hi)")).toBe("<p>x</p>");
    expect(renderMarkdown("[x](//evil.example)")).toBe("<p>x</p>");
  });

  it("keeps safe links, with rel=noopener on external ones", () => {
    expect(renderMarkdown("[KB](/kb/1)")).toBe('<p><a href="/kb/1">KB</a></p>');
    const html = renderMarkdown("[Docs](https://example.com/a?b=1&c=2)");
    expect(html).toContain('href="https://example.com/a?b=1&amp;c=2"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it("cannot break out of the href attribute", () => {
    const html = renderMarkdown('[x](https://a.example/"onmouseover="alert(1))');
    expect(html).not.toMatch(/"\s*onmouseover=/);
  });
});

describe("isSafeUrl", () => {
  it.each([
    ["https://a.example", true],
    ["mailto:it@acme.example", true],
    ["/kb/abc", true],
    ["#steps", true],
    ["JavaScript:alert(1)", false],
    ["//evil.example", false],
    ["vbscript:x", false],
  ])("%s -> %s", (url, safe) => {
    expect(isSafeUrl(url)).toBe(safe);
  });
});

describe("markdownToPlainText", () => {
  it("strips symbols and keeps link text", () => {
    expect(markdownToPlainText("## Title\n**bold** [link](https://x.example)")).toBe("Title bold link");
  });
});
