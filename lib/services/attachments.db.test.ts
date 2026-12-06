// Attachments service against a real Postgres and a real local blob folder:
// both ways of uploading, who may open what, the server-side limits, and the
// clean-up of uploads never sent.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BlobStore } from "@/lib/adapters/blob/types";
import { aiActor, systemActor, userActor, wallboardActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { attachments, messages, tickets, users } from "@/lib/db/schema";
import { Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

// The store the service sees. Tests swap it to try each kind of install.
const storeRef: { current: BlobStore | null } = { current: null };
vi.mock("@/lib/adapters/blob", () => ({ getBlobStore: () => storeRef.current }));

const MB = 1024 * 1024;

describe("attachments service", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let blobDir: string;
  let db: Db;
  let svc: typeof import("./attachments");
  let localStore: BlobStore;
  let directStore: BlobStore;
  let kim: Actor;
  let leo: Actor;
  let requester: Actor;
  let ticketNumber: number;
  let ticketId: string;
  let otherTicketId: string;

  const text = async (stream: ReadableStream) => new Response(stream).text();

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    blobDir = await mkdtemp(path.join(os.tmpdir(), "unseat-attachments-"));
    const { createLocalBlobStore } = await import("@/lib/adapters/blob/local");
    localStore = createLocalBlobStore(blobDir);
    // A local store that also takes direct uploads, like Vercel Blob: the
    // token request only runs the service's check.
    directStore = {
      ...localStore,
      directUpload: {
        async handleTokenRequest(_request, body, { check }) {
          const { payload } = body as { payload: { pathname: string; clientPayload: string | null } };
          await check(payload.pathname, payload.clientPayload);
          return { type: "blob.generate-client-token", clientToken: "test" };
        },
      },
    };
    storeRef.current = localStore;
    svc = await import("./attachments");
    db = (await import("@/lib/db/client")).getDb();

    const [k, l, r] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "leo@acme-robotics.example", name: "Leo Agent", role: "agent" },
        { email: "pat@example.com", name: "Pat Customer", role: "requester" },
      ])
      .returning();
    kim = userActor({ id: k.id, role: "agent" });
    leo = userActor({ id: l.id, role: "agent" });
    requester = userActor({ id: r.id, role: "requester" });
    const [t1, t2] = await db
      .insert(tickets)
      .values([
        { subject: "Robot arm stuck", requesterId: r.id, teamId: "00000000-0000-4000-8000-00000000c001" },
        { subject: "Other ticket", requesterId: r.id, teamId: "00000000-0000-4000-8000-00000000c001" },
      ])
      .returning();
    // Like an install after migration 0013: every agent is in the default team ("Service Desk").
    await db.execute(sql`insert into team_members (team_id, user_id) select '00000000-0000-4000-8000-00000000c001', id from users where role in ('agent', 'admin') on conflict do nothing`);
    ticketNumber = t1.number;
    ticketId = t1.id;
    otherTicketId = t2.id;
  }, 180_000);

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(blobDir, { recursive: true, force: true });
  }, 60_000);

  /** Sends an upload: what tickets.reply does when it claims the file. */
  async function markSent(attachmentId: string) {
    const [message] = await db
      .insert(messages)
      .values({ ticketId, channel: "email", direction: "out", authorType: "agent", bodyText: "Here you go." })
      .returning();
    await db.update(attachments).set({ messageId: message.id }).where(eq(attachments.id, attachmentId));
  }

  const pdf = (bytes = "%PDF-1.4 test") => ({
    ticketNumber,
    filename: "Service manual.pdf",
    contentType: "application/pdf",
    data: Buffer.from(bytes),
  });

  describe("plain POST (local disk)", () => {
    it("stores the file and an unsent row, and returns the one URL", async () => {
      const dto = await svc.uploadAttachment(kim, pdf());
      expect(dto).toMatchObject({ filename: "Service manual.pdf", size: 13, contentType: "application/pdf", inline: false });
      expect(dto.url).toBe(`/api/attachments/${dto.id}`);

      const [row] = await db.select().from(attachments).where(eq(attachments.id, dto.id));
      expect(row).toMatchObject({ ticketId, uploadedBy: kim.id, messageId: null });
      expect(row.uploadedAt).not.toBeNull();
      expect(row.blobKey).toBe(`uploads/${ticketId}/${dto.id}/Service_manual.pdf`);
      expect(await readFile(path.join(blobDir, row.blobKey), "utf8")).toBe("%PDF-1.4 test");
    });

    it("refuses files over 10 MB and files that can run code", async () => {
      const big = { ...pdf(), data: Buffer.alloc(10 * MB + 1) };
      await expect(svc.uploadAttachment(kim, big)).rejects.toBeInstanceOf(ValidationFailed);
      await expect(svc.uploadAttachment(kim, { ...pdf(), filename: "setup.exe" })).rejects.toBeInstanceOf(ValidationFailed);
      await expect(svc.uploadAttachment(kim, { ...pdf(), filename: "page.txt", contentType: "text/html" })).rejects.toBeInstanceOf(
        ValidationFailed,
      );
      // Exactly 10 MB is fine.
      await expect(svc.uploadAttachment(kim, { ...pdf(), data: Buffer.alloc(10 * MB) })).resolves.toMatchObject({ size: 10 * MB });
    });

    it("needs a real ticket and someone allowed to upload", async () => {
      await expect(svc.uploadAttachment(kim, { ...pdf(), ticketNumber: 999_999 })).rejects.toBeInstanceOf(NotFound);
      await expect(svc.uploadAttachment(aiActor(), pdf())).rejects.toBeInstanceOf(Forbidden);
      await expect(svc.uploadAttachment(requester, pdf())).rejects.toBeInstanceOf(Forbidden);
    });

    it("says so when there's no file storage", async () => {
      storeRef.current = null;
      try {
        expect(svc.uploadMode()).toBe("none");
        await expect(svc.uploadAttachment(kim, pdf())).rejects.toBeInstanceOf(svc.StorageNotConfigured);
      } finally {
        storeRef.current = localStore;
      }
      expect(svc.uploadMode()).toBe("post");
    });
  });

  describe("opening files", () => {
    it("shows an unsent upload only to its uploader, then to staff once sent", async () => {
      const dto = await svc.uploadAttachment(kim, pdf("draft only"));
      expect(await text((await svc.openAttachment(kim, { id: dto.id })).body)).toBe("draft only");
      await expect(svc.openAttachment(leo, { id: dto.id })).rejects.toBeInstanceOf(NotFound);

      await markSent(dto.id);
      const opened = await svc.openAttachment(leo, { id: dto.id });
      expect(opened.attachment).toMatchObject({ id: dto.id, filename: "Service manual.pdf", contentType: "application/pdf" });
      expect(await text(opened.body)).toBe("draft only");
    });

    it("never opens files for requesters, wallboards or the AI, even on their own ticket", async () => {
      const dto = await svc.uploadAttachment(kim, pdf());
      await markSent(dto.id);
      await expect(svc.openAttachment(requester, { id: dto.id })).rejects.toBeInstanceOf(Forbidden);
      await expect(svc.openAttachment(wallboardActor("00000000-0000-4000-8000-000000000000"), { id: dto.id })).rejects.toBeInstanceOf(
        Forbidden,
      );
      await expect(svc.openAttachment(aiActor(), { id: dto.id })).rejects.toBeInstanceOf(Forbidden);
    });

    it("opens a received file that only knows its ticket through its message", async () => {
      const [message] = await db
        .insert(messages)
        .values({ ticketId, channel: "email", direction: "in", authorType: "requester", bodyText: "Photo attached." })
        .returning();
      await mkdir(path.join(blobDir, "received"), { recursive: true });
      await writeFile(path.join(blobDir, "received/photo.png"), "png-bytes");
      const [row] = await db
        .insert(attachments)
        .values({ messageId: message.id, filename: "photo.png", contentType: "image/png", size: 9, blobKey: "received/photo.png" })
        .returning();
      const opened = await svc.openAttachment(leo, { id: row.id });
      expect(await text(opened.body)).toBe("png-bytes");
    });

    it("says not found for unknown ids", async () => {
      await expect(svc.openAttachment(kim, { id: "00000000-0000-4000-8000-000000000001" })).rejects.toBeInstanceOf(NotFound);
    });
  });

  describe("direct upload (Vercel Blob style)", () => {
    beforeAll(() => {
      storeRef.current = directStore;
    });
    afterAll(() => {
      storeRef.current = localStore;
    });

    const start = (actor: Actor, size = 9) =>
      svc.startUpload(actor, { ticketNumber, filename: "wiring photo.jpg", contentType: "image/jpeg", size });

    it("reserves an exact path, accepts only that path from that person, then checks what arrived", async () => {
      expect(svc.uploadMode()).toBe("direct");
      const { id, pathname } = await start(kim);
      expect(pathname).toBe(`uploads/${ticketId}/${id}/wiring_photo.jpg`);

      // The token is only for this path, for Kim.
      await expect(svc.checkDirectUploadToken(kim, { id, pathname })).resolves.toBeUndefined();
      await expect(svc.checkDirectUploadToken(kim, { id, pathname: `uploads/${otherTicketId}/x/raw.eml` })).rejects.toBeInstanceOf(
        Forbidden,
      );
      await expect(svc.checkDirectUploadToken(leo, { id, pathname })).rejects.toBeInstanceOf(Forbidden);

      // Not usable until it has arrived and been checked.
      await expect(svc.openAttachment(kim, { id })).rejects.toBeInstanceOf(NotFound);
      await expect(svc.completeUpload(kim, { id })).rejects.toBeInstanceOf(ValidationFailed);

      await localStore.put(pathname, Buffer.from("jpeg-data-12"), "image/jpeg");
      await expect(svc.completeUpload(leo, { id })).rejects.toBeInstanceOf(NotFound);
      const dto = await svc.completeUpload(kim, { id });
      expect(dto).toMatchObject({ id, filename: "wiring photo.jpg", size: 12, contentType: "image/jpeg" });
      expect(await svc.completeUpload(kim, { id })).toEqual(dto); // safe to ask twice

      // Finished: no new token for that path (no overwriting).
      await expect(svc.checkDirectUploadToken(kim, { id, pathname })).rejects.toBeInstanceOf(Forbidden);
      expect(await text((await svc.openAttachment(kim, { id })).body)).toBe("jpeg-data-12");
    });

    it("runs the same check through the token request", async () => {
      const { id, pathname } = await start(kim);
      const direct = directStore.directUpload!;
      const request = new Request("http://localhost/api/attachments/upload", { method: "POST" });
      const tokenFor = (actor: Actor, body: object) =>
        direct.handleTokenRequest(request, body, {
          maxBytes: 10 * MB,
          check: (p, payload) => svc.checkDirectUploadToken(actor, { id: payload ?? "", pathname: p }),
        });
      await expect(tokenFor(kim, { payload: { pathname, clientPayload: id } })).resolves.toMatchObject({ clientToken: "test" });
      await expect(tokenFor(leo, { payload: { pathname, clientPayload: id } })).rejects.toBeInstanceOf(Forbidden);
      await expect(tokenFor(kim, { payload: { pathname, clientPayload: null } })).rejects.toBeInstanceOf(ValidationFailed);
    });

    it("refuses at the start what it would refuse later, and removes a file that arrives too big", async () => {
      await expect(start(kim, 10 * MB + 1)).rejects.toBeInstanceOf(ValidationFailed);
      await expect(
        svc.startUpload(kim, { ticketNumber, filename: "macro.js", contentType: "text/plain", size: 10 }),
      ).rejects.toBeInstanceOf(ValidationFailed);

      // The browser said 9 bytes, but sent more than 10 MB.
      const { id, pathname } = await start(kim);
      await localStore.put(pathname, Buffer.alloc(10 * MB + 1), "image/jpeg");
      await expect(svc.completeUpload(kim, { id })).rejects.toBeInstanceOf(ValidationFailed);
      expect(await db.select().from(attachments).where(eq(attachments.id, id))).toHaveLength(0);
      await expect(stat(path.join(blobDir, pathname))).rejects.toThrow();
    });
  });

  describe("clean-up", () => {
    it("removes uploads unsent after 24 hours, file and row, and nothing else", async () => {
      const old = await svc.uploadAttachment(kim, pdf("old"));
      const recent = await svc.uploadAttachment(kim, pdf("recent"));
      const oldSent = await svc.uploadAttachment(kim, pdf("old but sent"));
      await markSent(oldSent.id);
      const ago = sql`now() - interval '25 hours'`;
      await db.update(attachments).set({ createdAt: ago }).where(sql`${attachments.id} in (${old.id}, ${oldSent.id})`);
      const [oldRow] = await db.select().from(attachments).where(eq(attachments.id, old.id));

      await expect(svc.cleanupUnsentUploads(kim)).rejects.toBeInstanceOf(Forbidden);
      const result = await svc.cleanupUnsentUploads(systemActor());
      expect(result).toMatchObject({ fileErrors: 0 });
      expect(result.deleted).toBeGreaterThanOrEqual(1);

      const ids = (await db.select({ id: attachments.id }).from(attachments)).map((r) => r.id);
      expect(ids).not.toContain(old.id);
      expect(ids).toContain(recent.id);
      expect(ids).toContain(oldSent.id);
      await expect(stat(path.join(blobDir, oldRow.blobKey))).rejects.toThrow();
      expect(await svc.cleanupUnsentUploads(systemActor())).toEqual({ deleted: 0, fileErrors: 0 });
    });

    it("also removes direct uploads whose file never arrived", async () => {
      storeRef.current = directStore;
      try {
        const { id } = await svc.startUpload(kim, { ticketNumber, filename: "never.png", contentType: "image/png", size: 5 });
        await db.update(attachments).set({ createdAt: sql`now() - interval '25 hours'` }).where(eq(attachments.id, id));
        expect(await svc.cleanupUnsentUploads(systemActor())).toEqual({ deleted: 1, fileErrors: 0 });
      } finally {
        storeRef.current = localStore;
      }
    });
  });
});
