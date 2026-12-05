import { describe, expect, it } from "vitest";
import { contentDisposition, downloadHeaders } from "./download-headers";

describe("downloadHeaders", () => {
  it("displays png, jpeg, gif and webp in the page", () => {
    for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
      expect(downloadHeaders({ filename: "photo", contentType: type }).get("Content-Disposition")).toMatch(/^inline;/);
    }
  });

  it("makes everything else a download, SVG and HTML included", () => {
    for (const [filename, type] of [
      ["logo.svg", "image/svg+xml"],
      ["manual.pdf", "application/pdf"],
      ["page.html", "text/html"],
      ["photo.png", "text/html"], // a lying type is still a download
      ["setup.exe", "image/png"], // a dangerous extension is never displayed
    ]) {
      expect(downloadHeaders({ filename, contentType: type }).get("Content-Disposition"), filename).toMatch(/^attachment;/);
    }
  });

  it("always sends nosniff, a sandbox CSP and a private cache", () => {
    for (const type of ["image/png", "application/pdf", ""]) {
      const headers = downloadHeaders({ filename: "f", contentType: type });
      expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(headers.get("Content-Security-Policy")).toBe("sandbox");
      expect(headers.get("Cache-Control")).toBe("private, max-age=300");
    }
    expect(downloadHeaders({ filename: "f", contentType: "" }).get("Content-Type")).toBe("application/octet-stream");
  });
});

describe("contentDisposition", () => {
  it("keeps any filename safe, with an exact UTF-8 copy", () => {
    expect(contentDisposition("attachment", "Report.pdf")).toBe(`attachment; filename="Report.pdf"; filename*=UTF-8''Report.pdf`);
    expect(contentDisposition("attachment", 'Bad "name"\\.pdf')).toBe(
      `attachment; filename="Bad _name__.pdf"; filename*=UTF-8''Bad%20%22name%22%5C.pdf`,
    );
    expect(contentDisposition("inline", "Übersicht (1).png")).toBe(
      `inline; filename="_bersicht (1).png"; filename*=UTF-8''%C3%9Cbersicht%20%281%29.png`,
    );
    // No header injection through a newline.
    expect(contentDisposition("attachment", "a\r\nSet-Cookie: x.pdf")).not.toMatch(/[\r\n]/);
  });
});
