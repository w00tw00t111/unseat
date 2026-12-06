// @vitest-environment happy-dom
//
// When the browser can't reach Vercel Blob (an office network or extension
// blocking it), a small file must still upload, through our own server.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const blobUpload = vi.fn();
vi.mock("@vercel/blob/client", () => ({ upload: (...args: unknown[]) => blobUpload(...args) }));

import { UploadError, uploadAttachmentFile } from "./upload-client";

const DTO = { id: "a1", filename: "image.png", size: 3, contentType: "image/png", url: "/api/attachments/a1", inline: false };

/** Records each XMLHttpRequest the POST path opens, and answers 201. */
class FakeXhr {
  static sent: FormData[] = [];
  upload = { onprogress: null as unknown };
  status = 0;
  responseText = "";
  responseType = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open() {}
  abort() {}
  send(body: FormData) {
    FakeXhr.sent.push(body);
    this.status = 201;
    this.responseText = JSON.stringify(DTO);
    queueMicrotask(() => this.onload?.());
  }
}

function png(size: number): File {
  return new File([new Uint8Array(size)], "image.png", { type: "image/png" });
}

beforeEach(() => {
  FakeXhr.sent = [];
  blobUpload.mockReset();
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ id: "a1", pathname: "uploads/t/a1/image.png" }, { status: 201 })),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("direct upload when the browser can't reach the file store", () => {
  it("sends a small file through our server instead", async () => {
    blobUpload.mockRejectedValue(new TypeError("Failed to fetch"));
    const result = await uploadAttachmentFile({ ticketNumber: 7, file: png(300_000), mode: "direct" });
    expect(result).toEqual(DTO);
    expect(FakeXhr.sent).toHaveLength(1);
    expect(FakeXhr.sent[0].get("ticketNumber")).toBe("7");
    expect((FakeXhr.sent[0].get("file") as File).name).toBe("image.png");
    // The real reason stays visible in the console.
    expect(console.error).toHaveBeenCalled();
  });

  it("names the reason for a file too big for the server route", async () => {
    blobUpload.mockRejectedValue(new Error("Vercel Blob: Failed to fetch"));
    const failure = uploadAttachmentFile({ ticketNumber: 7, file: png(5 * 1024 * 1024), mode: "direct" });
    await expect(failure).rejects.toBeInstanceOf(UploadError);
    await expect(failure).rejects.toThrow(/didn't upload: Failed to fetch/);
    expect(FakeXhr.sent).toHaveLength(0);
  });

  it("doesn't retry an upload the agent cancelled", async () => {
    const controller = new AbortController();
    blobUpload.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    await expect(
      uploadAttachmentFile({ ticketNumber: 7, file: png(1000), mode: "direct", signal: controller.signal }),
    ).rejects.toThrow("Aborted");
    expect(FakeXhr.sent).toHaveLength(0);
  });

  it("still confirms a direct upload that worked", async () => {
    blobUpload.mockResolvedValue({});
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(Response.json({ id: "a1", pathname: "uploads/t/a1/image.png" }, { status: 201 }))
      .mockResolvedValueOnce(Response.json(DTO));
    const result = await uploadAttachmentFile({ ticketNumber: 7, file: png(1000), mode: "direct" });
    expect(result).toEqual(DTO);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ type: "complete", id: "a1" });
    expect(FakeXhr.sent).toHaveLength(0);
  });
});
