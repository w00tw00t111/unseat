import { describe, expect, it } from "vitest";
import { sanitizeEmailHtml } from "./sanitize";

describe("sanitizeEmailHtml", () => {
  it("keeps basic formatting", () => {
    expect(sanitizeEmailHtml("<p>Hello <strong>Ann</strong></p>")).toBe("<p>Hello <strong>Ann</strong></p>");
  });

  it("removes scripts, handlers, styles and forms", () => {
    const out = sanitizeEmailHtml(
      '<p onclick="steal()">Hi</p><script>alert(1)</script><style>p{}</style><form><input></form><iframe src="x"></iframe>',
    );
    expect(out).toBe("<p>Hi</p>");
  });

  it("drops javascript: links and makes links safe", () => {
    expect(sanitizeEmailHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a target="_blank" rel="noopener noreferrer nofollow">x</a>');
    expect(sanitizeEmailHtml('<a href="https://acme.example/kb">kb</a>')).toContain('href="https://acme.example/kb"');
    // The email can't choose its own target or rel.
    expect(sanitizeEmailHtml('<a href="https://x.example" target="_self" rel="opener">x</a>')).toBe(
      '<a href="https://x.example" target="_blank" rel="noopener noreferrer nofollow">x</a>',
    );
  });

  it("blocks remote images (tracking pixels) but keeps inline ones", () => {
    expect(sanitizeEmailHtml('<p>Hi</p><img src="https://tracker.example/p.gif">')).toBe("<p>Hi</p>");
    expect(sanitizeEmailHtml('<img src="data:image/png;base64,AAAA">')).toContain("data:image/png");
  });

  it("returns null for empty input", () => {
    expect(sanitizeEmailHtml("")).toBeNull();
    expect(sanitizeEmailHtml("<script>x</script>")).toBeNull();
  });
});

describe("htmlToText", () => {
  it("keeps line breaks and decodes entities", async () => {
    const { htmlToText } = await import("./sanitize");
    expect(htmlToText("<p>Hi &amp; hello</p><p>Line 2<br>Line 3</p><script>x()</script>")).toBe("Hi & hello\nLine 2\nLine 3");
  });
});
