import { describe, expect, it } from "vitest";
import { htmlToText, normalizeContentId, referencedContentIds, sanitizeAgentHtml, sanitizeEmailHtml } from "./sanitize";

const ID = "3f2b8c1e-9a4d-4e7b-8f10-2c3d4e5f6a7b";
const ID2 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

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

  it("keeps remote images hidden: the address moves to data-remote-src, with no src", () => {
    expect(sanitizeEmailHtml('<p>Hi</p><img src="https://tracker.example/p.gif" alt="logo">')).toBe(
      '<p>Hi</p><img alt="logo" data-remote-src="https://tracker.example/p.gif" />',
    );
  });

  it("never trusts a data-remote-src the email brings itself", () => {
    expect(sanitizeEmailHtml('<img data-remote-src="javascript:alert(1)">')).toBeNull();
    expect(sanitizeEmailHtml('<img src="javascript:alert(1)">')).toBeNull();
  });

  it("points cid: images at their stored attachment and drops unknown ones", () => {
    const cidMap = new Map([["image001@01d9.abc", ID]]);
    expect(sanitizeEmailHtml('<img src="cid:Image001@01D9.ABC" alt="chart">', { cidMap })).toBe(`<img alt="chart" src="/api/attachments/${ID}" />`);
    expect(sanitizeEmailHtml('<p>x</p><img src="cid:missing@x">', { cidMap })).toBe("<p>x</p>");
  });

  it("keeps data: images within the size cap, but never svg or a relative URL into the app", () => {
    expect(sanitizeEmailHtml('<img src="data:image/png;base64,AAAA">')).toContain("data:image/png");
    expect(sanitizeEmailHtml('<p>x</p><img src="data:image/svg+xml;base64,AAAA">')).toBe("<p>x</p>");
    expect(sanitizeEmailHtml(`<p>x</p><img src="/api/attachments/${ID}">`)).toBe("<p>x</p>");
  });

  it("returns null for empty input", () => {
    expect(sanitizeEmailHtml("")).toBeNull();
    expect(sanitizeEmailHtml("<script>x</script>")).toBeNull();
  });
});

describe("referencedContentIds", () => {
  it("lists the cid: images the HTML shows", () => {
    expect([...referencedContentIds('<img src="cid:A@x"><img src=cid:b@Y alt=""><img src="https://x.example/a.png">')]).toEqual(["a@x", "b@y"]);
    expect(normalizeContentId("<Image001@01D9.ABC>")).toBe("image001@01d9.abc");
  });
});

describe("sanitizeAgentHtml", () => {
  it("keeps the editor's formatting and our own images, and lists those images", () => {
    const out = sanitizeAgentHtml(
      `<p><strong>Fixed</strong>, see:</p><ul><li>step <em>one</em></li></ul><img src="/api/attachments/${ID}" alt="before"><img src="https://app.example/api/attachments/${ID2.toUpperCase()}"><img src="/api/attachments/${ID}">`,
    );
    expect(out.imageIds).toEqual([ID, ID2]);
    expect(out.html).toContain(`<img alt="before" src="/api/attachments/${ID}" />`);
    expect(out.html).toContain(`<img src="/api/attachments/${ID2}" />`);
    expect(out.html).toContain("<ul><li>step <em>one</em></li></ul>");
  });

  it("drops remote and data: images, scripts and handlers", () => {
    const out = sanitizeAgentHtml('<p onclick="x()">Hi</p><img src="https://evil.example/a.png"><img src="data:image/png;base64,AAAA"><script>x()</script>');
    expect(out).toEqual({ html: "<p>Hi</p>", imageIds: [] });
    expect(sanitizeAgentHtml("<p> </p>").html).toBe("<p> </p>");
    expect(sanitizeAgentHtml("<script>x</script>").html).toBeNull();
  });
});

describe("htmlToText", () => {
  it("keeps line breaks and decodes entities", () => {
    expect(htmlToText("<p>Hi &amp; hello</p><p>Line 2<br>Line 3</p><script>x()</script>")).toBe("Hi & hello\nLine 2\nLine 3");
  });

  it("turns list items into dashes", () => {
    expect(htmlToText("<p>Try:</p><ul><li>Restart</li><li>Reinstall</li></ul>")).toBe("Try:\n\n- Restart\n- Reinstall");
  });
});
