// POST /api/attachments/upload: where the reply editor sends files.
//
// The browser helper (lib/attachments/upload-client.ts) picks the way in:
// - multipart/form-data { ticketNumber, file }: the file comes through us
//   (local disk, Docker).
// - JSON { type: "start" | "complete" }, plus the token request the
//   @vercel/blob client makes: the file goes straight to Vercel Blob, which
//   avoids Vercel's 4.5 MB request limit.
// All the checks live in lib/services/attachments.ts.

import { MAX_FILE_BYTES } from "@/lib/attachments/rules";
import { getBlobStore } from "@/lib/adapters/blob";
import { getCurrentActor } from "@/lib/auth/session";
import { toHttpError, ValidationFailed } from "@/lib/errors";
import {
  StorageNotConfigured,
  checkDirectUploadToken,
  completeUpload,
  startUpload,
  uploadAttachment,
} from "@/lib/services/attachments";

/** Room for the form's own fields and boundaries around a full-size file. */
const FORM_OVERHEAD_BYTES = 64 * 1024;

function error(err: unknown): Response {
  const { status, body } = toHttpError(err);
  if (status >= 500) console.error("attachment upload failed", err);
  return Response.json(body, { status });
}

async function fromForm(request: Request, actor: NonNullable<Awaited<ReturnType<typeof getCurrentActor>>>) {
  // Refuse oversized bodies before reading them.
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_FILE_BYTES + FORM_OVERHEAD_BYTES) {
    return Response.json({ error: "TooLarge", message: "Files can be up to 10 MB." }, { status: 413 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ValidationFailed({ file: "The upload didn't arrive complete. Try again." });
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw new ValidationFailed({ file: "Choose a file to upload." });
  const result = await uploadAttachment(actor, {
    ticketNumber: Number(form.get("ticketNumber")),
    filename: file.name,
    contentType: file.type,
    data: Buffer.from(await file.arrayBuffer()),
  });
  return Response.json(result, { status: 201 });
}

async function fromJson(request: Request, actor: NonNullable<Awaited<ReturnType<typeof getCurrentActor>>>) {
  const body = (await request.json().catch(() => null)) as { type?: unknown; [key: string]: unknown } | null;
  switch (body?.type) {
    case "start":
      return Response.json(await startUpload(actor, body as never), { status: 201 });
    case "complete":
      return Response.json(await completeUpload(actor, body as never));
    case "blob.generate-client-token": {
      const direct = getBlobStore()?.directUpload;
      if (!direct) throw new StorageNotConfigured();
      const result = await direct.handleTokenRequest(request, body, {
        maxBytes: MAX_FILE_BYTES,
        check: (pathname, clientPayload) => checkDirectUploadToken(actor, { id: clientPayload ?? "", pathname }),
      });
      return Response.json(result);
    }
    default:
      throw new ValidationFailed({ type: "Unknown upload request." });
  }
}

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (!actor) return Response.json({ error: "Unauthorized", message: "Sign in to upload files." }, { status: 401 });
  try {
    const type = request.headers.get("content-type") ?? "";
    return type.startsWith("multipart/form-data") ? await fromForm(request, actor) : await fromJson(request, actor);
  } catch (err) {
    return error(err);
  }
}
