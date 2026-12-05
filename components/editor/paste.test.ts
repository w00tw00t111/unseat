// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { normalisePastedHtml } from "./paste";

const clean = (html: string) => normalisePastedHtml(html);

describe("normalisePastedHtml: Word and Outlook", () => {
  // Trimmed from what Word for Windows puts on the clipboard (Outlook's editor is Word, so it pastes the same).
  const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=Generator content="Microsoft Word 15">
<style><!-- p.MsoNormal {margin:0cm;} --></style><!--[if gte mso 9]><xml><w:WordDocument></w:WordDocument></xml><![endif]--></head>
<body lang=EN-GB><!--StartFragment-->
<p class=MsoNormal>Hi Priya,<o:p></o:p></p>
<p class=MsoNormal><o:p>&nbsp;</o:p></p>
<p class=MsoNormal>Please try these steps <b>before</b> <i>Friday</i>, and <span style='text-decoration:underline'>restart</span> after each one:<o:p></o:p></p>
<p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>1.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span><![endif]>Open Settings<o:p></o:p></p>
<p class=MsoListParagraphCxSpMiddle style='text-indent:-18.0pt;mso-list:l0 level2 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>a.<span>&nbsp; </span></span><![endif]>Choose <span style='font-family:Consolas'>Network</span><o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>2.<span>&nbsp; </span></span><![endif]>Reset the adapter<o:p></o:p></p>
<p class=MsoNormal><img width=200 src="file:///C:/Users/x/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png"><o:p></o:p></p>
<p class=MsoListParagraph style='mso-list:l1 level1 lfo2'><![if !supportLists]><span style='font-family:Symbol;mso-list:Ignore'>·<span>&nbsp;&nbsp; </span></span><![endif]>A bullet<o:p></o:p></p>
<!--EndFragment--></body></html>`;

  it("keeps the meaning and drops Office's markup", () => {
    const out = clean(WORD);
    expect(out).not.toMatch(/mso|Mso|o:p|<!--|<style|<xml|class=|style=/);
    expect(out).toContain("<p>Hi Priya,</p>");
    expect(out).toContain("<strong>before</strong>");
    expect(out).toContain("<em>Friday</em>");
    expect(out).toContain("<u>restart</u>");
  });

  it("turns Word's numbered paragraphs into a nested <ol>, and bullets into a <ul>", () => {
    const out = clean(WORD);
    expect(out).toContain("<ol><li>Open Settings<ol><li>Choose <code>Network</code></li></ol></li><li>Reset the adapter</li></ol>");
    expect(out).toContain("<ul><li>A bullet</li></ul>");
    // The typed markers are gone.
    expect(out).not.toMatch(/1\.|a\.|·/);
  });

  it("drops local file images and the &nbsp; spacer paragraphs", () => {
    const out = clean(WORD);
    expect(out).not.toContain("file:");
    expect(out).not.toContain("<img");
    expect(out).not.toMatch(/<p>\s*(&nbsp;|\u00a0)?\s*<\/p>/);
  });
});

describe("normalisePastedHtml: Google Docs", () => {
  const DOCS = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b3c4d-7fff-1234"><p dir="ltr" style="line-height:1.38;margin-top:0pt;"><span style="font-size:11pt;font-family:Arial;font-weight:400;">Your laptop is </span><span style="font-size:11pt;font-family:Arial;font-weight:700;">ready</span><span style="font-size:11pt;font-family:Arial;font-style:italic;font-weight:400;"> at the desk</span></p><ul style="margin-top:0;"><li dir="ltr" style="list-style-type:disc;"><p dir="ltr" role="presentation"><span style="font-weight:400;">Bring your badge</span></p></li></ul><h2 dir="ltr"><span>Opening hours</span></h2><p dir="ltr"><a href="https://docs.example/hours" style="text-decoration:none;"><span style="color:#1155cc;text-decoration:underline;">See the hours</span></a></p></b>`;

  it("unwraps the bold-but-normal wrapper, keeps real bold and italic", () => {
    const out = clean(DOCS);
    expect(out).not.toContain("docs-internal-guid");
    expect(out).toMatch(/^<p>Your laptop is <strong>ready<\/strong><em> at the desk<\/em><\/p>/);
  });

  it("keeps lists and links, and turns a heading into a bold paragraph", () => {
    const out = clean(DOCS);
    expect(out).toContain("<ul><li><p>Bring your badge</p></li></ul>");
    expect(out).toContain("<p><strong>Opening hours</strong></p>");
    expect(out).toContain('<a href="https://docs.example/hours">');
  });
});

describe("normalisePastedHtml: web pages", () => {
  it("removes scripts, forms and unsafe links, keeps images that can be uploaded", () => {
    const out = clean(`<div class="post"><h1>Reset your PIN</h1><script>alert(1)</script>
      <p onclick="steal()">Go to <a href="javascript:alert(1)">this link</a> or <a href="https://help.example/pin" target="_blank" rel="noopener">the guide</a>.</p>
      <form><input value="x"><button>Go</button></form>
      <img src="https://help.example/pin.png" alt="PIN screen" width="300" onerror="x()"><img src="cid:image001.png@01D0">
      <table><tr><th>Step</th><th>Action</th></tr><tr><td>1</td><td>Open the app</td></tr></table>
      <blockquote><p>Quoted text</p></blockquote><pre><code>ipconfig /release</code></pre></div>`);
    expect(out).not.toMatch(/script|alert|onclick|onerror|<form|<input|<button|target=|class=|width=|cid:/);
    expect(out).toContain("<p><strong>Reset your PIN</strong></p>");
    expect(out).toContain('Go to this link or <a href="https://help.example/pin">the guide</a>.');
    expect(out).toContain('<img src="https://help.example/pin.png" alt="PIN screen">');
    expect(out).toContain("<p>Step · Action</p><p>1 · Open the app</p>");
    expect(out).toContain("<blockquote><p>Quoted text</p></blockquote>");
    expect(out).toContain("<pre><code>ipconfig /release</code></pre>");
  });

  it("turns a div of inline text into a paragraph", () => {
    expect(clean("<div>One line</div><div><span>Two</span> lines</div>")).toBe("<p>One line</p><p>Two lines</p>");
  });
});
