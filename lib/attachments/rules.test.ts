import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES, displaysInline, extensionOf, formatBytes, isBlockedFile, isDisplayableImage, outgoingFileIssues } from "./rules";

const MB = 1024 * 1024;

describe("isBlockedFile", () => {
  it("blocks files that can run code, by extension or by type", () => {
    expect(isBlockedFile({ filename: "setup.EXE", contentType: "application/octet-stream" })).toBe(true);
    expect(isBlockedFile({ filename: "invoice.pdf.js", contentType: "application/pdf" })).toBe(true);
    expect(isBlockedFile({ filename: "page.htm", contentType: "application/octet-stream" })).toBe(true);
    expect(isBlockedFile({ filename: "note", contentType: "Text/HTML; charset=utf-8" })).toBe(true);
    expect(isBlockedFile({ filename: "run", contentType: "application/x-msdownload" })).toBe(true);
  });

  it("lets ordinary documents and images through", () => {
    expect(isBlockedFile({ filename: "report.pdf", contentType: "application/pdf" })).toBe(false);
    expect(isBlockedFile({ filename: "screen.png", contentType: "image/png" })).toBe(false);
    expect(isBlockedFile({ filename: "data.json", contentType: "application/json" })).toBe(false);
  });
});

describe("isDisplayableImage", () => {
  it("shows png, jpeg, gif and webp, never svg", () => {
    expect(isDisplayableImage({ filename: "a.png", contentType: "image/png" })).toBe(true);
    expect(isDisplayableImage({ filename: "a.jpg", contentType: "image/jpeg" })).toBe(true);
    expect(isDisplayableImage({ filename: "a.svg", contentType: "image/svg+xml" })).toBe(false);
    // A blocked name wins over an image type.
    expect(isDisplayableImage({ filename: "a.png.exe", contentType: "image/png" })).toBe(false);
  });
});

describe("displaysInline", () => {
  it("shows only png, jpeg, gif and webp in the page", () => {
    expect(displaysInline("image/png")).toBe(true);
    expect(displaysInline("IMAGE/WEBP; q=1")).toBe(true);
    expect(displaysInline("image/svg+xml")).toBe(false);
    expect(displaysInline("application/pdf")).toBe(false);
    expect(displaysInline("text/html")).toBe(false);
  });
});

describe("outgoingFileIssues", () => {
  it("accepts files within the limits", () => {
    expect(outgoingFileIssues([{ filename: "a.pdf", contentType: "application/pdf", size: 9 * MB }])).toEqual([]);
  });

  it("explains each problem: blocked kind, file too big, message too big", () => {
    const issues = outgoingFileIssues([
      { filename: "tool.exe", contentType: "application/octet-stream", size: 1000 },
      { filename: "huge.zip", contentType: "application/zip", size: MAX_FILE_BYTES + 1 },
      { filename: "b.pdf", contentType: "application/pdf", size: 9 * MB },
      { filename: "c.pdf", contentType: "application/pdf", size: 9 * MB },
    ]);
    expect(issues).toHaveLength(3);
    expect(issues[0]).toMatch(/tool\.exe.*can run code/);
    expect(issues[1]).toMatch(/huge\.zip.*up to 10 MB/);
    expect(issues[2]).toMatch(/up to 25 MB/);
  });
});

describe("helpers", () => {
  it("reads extensions and formats sizes", () => {
    expect(extensionOf("Report.PDF")).toBe("pdf");
    expect(extensionOf("README")).toBe("");
    expect(formatBytes(120)).toBe("120 B");
    expect(formatBytes(830 * 1024)).toBe("830 KB");
    expect(formatBytes(2.4 * MB)).toBe("2.4 MB");
    expect(formatBytes(25 * MB)).toBe("25 MB");
  });
});
