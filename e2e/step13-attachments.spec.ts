// Files on tickets: an agent uploads through /api/attachments/upload, and
// /api/attachments/<id> serves each file with headers that stop the browser
// running it. Signed-out visitors get nothing.

import { expect, test } from "@playwright/test";
import { ensureAdmin } from "./fixtures";

const TOKEN = `files-${Date.now().toString(36)}`;

test("uploads are served with safe headers, to signed-in staff only", async ({ page, playwright, baseURL }) => {
  await ensureAdmin(page);
  const inbound = await page.request.post("/api/dev/inbound", {
    data: { from: "jo@acme-robotics.example", subject: `Photos of the gripper ${TOKEN}`, text: "See attached." },
  });
  expect(inbound.ok()).toBe(true);
  const { ticketNumber } = (await inbound.json()) as { ticketNumber: number };

  async function upload(name: string, mimeType: string, body: string | Buffer) {
    const response = await page.request.post("/api/attachments/upload", {
      multipart: { ticketNumber: String(ticketNumber), file: { name, mimeType, buffer: Buffer.from(body) } },
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()) as { id: string; url: string; size: number };
  }

  // A 1x1 transparent png.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  const image = await upload("gripper.png", "image/png", png);
  const manual = await upload("Wartung (Übersicht).pdf", "application/pdf", "%PDF-1.4 manual");
  const logo = await upload("logo.svg", "image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
  expect(image.url).toBe(`/api/attachments/${image.id}`);

  // Images display in the page; everything else, SVG included, downloads.
  const shown = await page.request.get(image.url);
  expect(shown.status()).toBe(200);
  expect(shown.headers()["content-type"]).toBe("image/png");
  expect(shown.headers()["content-disposition"]).toBe(`inline; filename="gripper.png"; filename*=UTF-8''gripper.png`);
  expect(Buffer.compare(await shown.body(), png)).toBe(0);

  const pdf = await page.request.get(manual.url);
  expect(pdf.headers()["content-disposition"]).toBe(
    `attachment; filename="Wartung (_bersicht).pdf"; filename*=UTF-8''Wartung%20%28%C3%9Cbersicht%29.pdf`,
  );
  expect(await pdf.text()).toBe("%PDF-1.4 manual");

  const svg = await page.request.get(logo.url);
  expect(svg.headers()["content-disposition"]).toMatch(/^attachment;/);

  for (const response of [shown, pdf, svg]) {
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
    expect(response.headers()["content-security-policy"]).toBe("sandbox");
    expect(response.headers()["cache-control"]).toBe("private, max-age=300");
  }

  // The server enforces the limits, whatever the browser does.
  const blocked = await page.request.post("/api/attachments/upload", {
    multipart: { ticketNumber: String(ticketNumber), file: { name: "run.exe", mimeType: "application/octet-stream", buffer: Buffer.from("MZ") } },
  });
  expect(blocked.status()).toBe(422);

  // A full 10 MB file arrives whole (the proxy buffers up to 11 MB); one byte more is refused.
  const full = await upload("scan.pdf", "application/pdf", Buffer.alloc(10 * 1024 * 1024, 7));
  expect(full.size).toBe(10 * 1024 * 1024);
  expect(await (await page.request.get(full.url)).body()).toHaveLength(10 * 1024 * 1024);
  const tooBig = await page.request.post("/api/attachments/upload", {
    multipart: {
      ticketNumber: String(ticketNumber),
      file: { name: "scan2.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) },
    },
  });
  expect(tooBig.status()).toBe(422);

  // Signed out: no file, no upload.
  const stranger = await playwright.request.newContext({ baseURL });
  try {
    expect((await stranger.get(image.url)).status()).toBe(401);
    const anonymous = await stranger.post("/api/attachments/upload", {
      multipart: { ticketNumber: String(ticketNumber), file: { name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") } },
    });
    expect(anonymous.status()).toBe(401);
  } finally {
    await stranger.dispose();
  }
});
