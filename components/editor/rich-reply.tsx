"use client";

// The rich text box for replies and internal notes.
//
// What it does:
// - Formatting: bold, italic, underline, lists, quotes, code, links. The
//   toolbar and the usual shortcuts both work (see toolbar.tsx).
// - Pasting from Word, Outlook, Google Docs or a web page keeps the meaning
//   and drops the clutter (paste.ts).
// - Images (pasted, dropped or picked) upload at once and sit in the text as
//   <img src="/api/attachments/<id>">. Other files become chips under the box.
// - The AI's draft arrives as Markdown and is loaded as formatted text.
// - Canned responses: the toolbar button and Ctrl/Cmd+/ ask the parent to
//   open its picker; typing "/" at the start of a word reports what follows
//   it, so the parent can show a quick list under the cursor. The chosen
//   response goes in at the cursor through insertHtml().
//
// It's "uncontrolled": the parent reads the content through onChange and
// changes it through the ref (focus, clear, setHtml, setMarkdown). Pushing
// HTML back in on every keystroke would make the editor re-read the whole
// document and lose the cursor and the undo history.
//
// Nothing here talks to the database. Uploads go through the `upload`
// function (Platform's upload client), and the parent's server action sends
// { bodyHtml, attachmentIds }, which the server sanitizes and checks again.

import "./editor.css";
import Image from "@tiptap/extension-image";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from "react";
import { renderMarkdown } from "@/components/kb/render-markdown";
import { CURSOR_MARK } from "@/lib/canned/view";
import { cn } from "@/lib/utils";
import { AttachmentChip, type ChipStatus } from "./attachment-chip";
import { normalisePastedHtml } from "./paste";
import { EditorToolbar } from "./toolbar";
import { appUpload, fileProblem, imageSourceToFile, isInlineImage, type UploadFn, type UploadMode } from "./uploads";

export type RichReplyValue = {
  /** The editor's HTML, or "" when there's nothing in it. */
  bodyHtml: string;
  /** Plain text, for "is it empty?" checks and Improve reply. */
  bodyText: string;
  /** Files shown as chips that finished uploading. Images in the text aren't listed: the server finds them. */
  attachmentIds: string[];
  /** True while any upload runs. Keep Send disabled until it's false. */
  uploading: boolean;
  /** Everything on the message so far, images in the text included. */
  totalBytes: number;
};

export type RichReplyHandle = {
  focus(): void;
  /** Empties the text and the chips, e.g. after a successful send. */
  clear(): void;
  setHtml(html: string): void;
  /** Loads Markdown (an AI draft or an improved reply) as formatted text. */
  setMarkdown(markdown: string): void;
  /**
   * Puts HTML in at the cursor (a canned response), replacing `range` (the
   * typed "/shortcut") if given. A CURSOR_MARK in it is removed and the
   * cursor left there; otherwise the cursor ends after what was inserted.
   */
  insertHtml(html: string, range?: { from: number; to: number }): void;
};

/** "/vpn" typed at the start of a word: what follows the slash, where it is, and where to draw a list. */
export type SlashState = { query: string; from: number; to: number; left: number; top: number; bottom: number };
export type SlashKey = "ArrowUp" | "ArrowDown" | "Enter" | "Tab" | "Escape";

type RichReplyProps = {
  /** id of the editable area, for the parent's aria-describedby or tests. */
  id?: string;
  ticketNumber: number;
  /**
   * Where files go on this install, from uploadMode() on the server. "none"
   * (also the default, until the page passes it) hides the image and attach
   * buttons, so nobody attaches a file that can't be stored.
   */
  uploadMode?: UploadMode;
  /** Read by screen readers as the box's name, e.g. "Reply to Priya Shah". */
  label: string;
  placeholder?: string;
  /** An AI draft to start with, loaded once. */
  initialMarkdown?: string;
  /** HTML to start with (a canned response being edited), loaded once. */
  initialHtml?: string;
  readOnly?: boolean;
  onChange?: (value: RichReplyValue) => void;
  /** Ctrl/Cmd+Enter. */
  onSubmit?: () => void;
  /** Swappable for tests and previews; defaults to the app's upload client for uploadMode. */
  upload?: UploadFn;
  /** The canned responses button and Ctrl/Cmd+/. Left out: no button. */
  onCannedRequest?: () => void;
  /** "Save as canned response" in the toolbar; null while there's nothing to save. Left out: no button. */
  onSaveCanned?: (() => void) | null;
  /** Called as a "/shortcut" is typed (null once it's gone). */
  onSlash?: (slash: SlashState | null) => void;
  /** While a "/" list is open, these keys go to it first; return true when it used the key. */
  onSlashKey?: (key: SlashKey) => boolean;
  className?: string;
};

type Chip = {
  key: string;
  filename: string;
  size: number;
  status: ChipStatus;
  progress?: number;
  error?: string;
  id?: string;
};

const IMAGE_TYPES = "image/png,image/jpeg,image/gif,image/webp";

/**
 * The image node, plus an `uploadId` while its file is still uploading. It's
 * written out as data-upload-id (so the CSS can dim it) and never read back
 * from pasted HTML, so nobody can paste a fake "uploading" image.
 */
const ReplyImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      uploadId: {
        default: null,
        parseHTML: () => null,
        renderHTML: (attrs: { uploadId?: string | null }) => (attrs.uploadId ? { "data-upload-id": attrs.uploadId } : {}),
      },
    };
  },
}).configure({ inline: true, allowBase64: true });

const subscribeNever = () => () => {};

/**
 * The editor only exists in the browser (it needs the DOM, and makes random
 * ids while it starts). On the server and the first paint this draws an
 * empty box of the same size, so nothing jumps when the editor appears.
 */
export const RichReply = forwardRef<RichReplyHandle, RichReplyProps>(function RichReply(props, ref) {
  const inBrowser = useSyncExternalStore(subscribeNever, () => true, () => false);
  if (!inBrowser)
    return (
      <div aria-hidden className={cn("rich-reply rounded-lg border bg-background", props.className)}>
        <div className="h-[3.3rem] border-b sm:h-10" />
        <div className="min-h-[7.5rem]" />
      </div>
    );
  return <RichReplyEditor {...props} ref={ref} />;
});

const RichReplyEditor = forwardRef<RichReplyHandle, RichReplyProps>(function RichReplyEditor(
  { id, ticketNumber, uploadMode = "none", label, placeholder, initialMarkdown, initialHtml: startingHtml, readOnly, onChange, onSubmit, upload: uploadOverride, onCannedRequest, onSaveCanned, onSlash, onSlashKey, className },
  ref,
) {
  const [chips, setChips] = useState<Chip[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [docVersion, setDocVersion] = useState(0);
  /** Images uploading inside the text, by uploadId: their size and how to cancel. */
  const inlineUploads = useRef(new Map<string, { size: number; abort: AbortController; preview?: string }>());
  /**
   * Chip uploads still running, by chip key. A chip that's no longer here was
   * removed or cleared, so a late answer from its upload is ignored.
   */
  const chipUploads = useRef(new Map<string, AbortController>());
  /** Images this box uploaded, by their address: their size. */
  const uploadedImages = useRef(new Map<string, number>());
  const dragDepth = useRef(0);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const upload = uploadOverride ?? appUpload(uploadMode);
  // The editor's handlers are created once; these refs let them see the latest props.
  const latest = useRef({ onSubmit, upload, ticketNumber, onCannedRequest, onSlash, onSlashKey });
  latest.current = { onSubmit, upload, ticketNumber, onCannedRequest, onSlash, onSlashKey };
  /** True while the text before the cursor is a "/shortcut" (the parent's list may be open). */
  const slashActive = useRef(false);
  const handleFilesRef = useRef<(files: File[], pos?: number) => void>(() => {});

  // The draft is read once, when the editor starts.
  const [initialHtml] = useState(() => (initialMarkdown ? markdownToEditorHtml(initialMarkdown) : startingHtml ? normalisePastedHtml(startingHtml) : ""));

  const editor = useEditor({
    // Rendered on the client only, so the server's HTML and the client's never disagree.
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: false,
        strike: false,
        horizontalRule: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: "https", protocols: ["mailto"], HTMLAttributes: { rel: "noopener", target: null } },
      }),
      ReplyImage,
    ],
    content: initialHtml,
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        class: "px-3 py-2.5 text-[0.9rem] leading-relaxed",
      },
      transformPastedHTML: (html) => normalisePastedHtml(html),
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length === 0) return false;
        // Word and Outlook put a picture of the copied text on the clipboard
        // next to the text itself: when there's real text, paste the text.
        const html = event.clipboardData?.getData("text/html") ?? "";
        if (html && new DOMParser().parseFromString(html, "text/html").body.textContent?.trim()) return false;
        handleFilesRef.current(files);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length === 0) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        handleFilesRef.current(files, pos);
        return true;
      },
      handleKeyDown: (_view, event) => {
        const mod = event.metaKey || event.ctrlKey;
        if (slashActive.current && !mod && !event.altKey && ["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(event.key)) {
          if (latest.current.onSlashKey?.(event.key as SlashKey)) {
            event.preventDefault();
            return true;
          }
        }
        if (mod && event.key === "/" && latest.current.onCannedRequest) {
          event.preventDefault();
          latest.current.onCannedRequest();
          return true;
        }
        if (mod && event.key === "Enter") {
          event.preventDefault();
          latest.current.onSubmit?.();
          return true;
        }
        if (mod && event.key.toLowerCase() === "k") {
          event.preventDefault();
          setLinkOpen(true);
          return true;
        }
        return false;
      },
    },
    onUpdate: () => setDocVersion((v) => v + 1),
    onTransaction: ({ editor: e }) => {
      const report = latest.current.onSlash;
      if (!report) return;
      const slash = e.isEditable ? slashAt(e) : null;
      if (!slash && !slashActive.current) return;
      slashActive.current = Boolean(slash);
      report(slash);
    },
  });

  // ----- Images inside the text -----

  /** Changes or removes the image that's uploading under `uploadId`. Not an undo step. */
  const patchImage = useCallback(
    (uploadId: string, attrs: Record<string, unknown> | null) => {
      if (!editor || editor.isDestroyed) return;
      const hit: { pos: number; size: number; attrs: Record<string, unknown> }[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (hit.length) return false;
        if (node.type.name === "image" && node.attrs.uploadId === uploadId) hit.push({ pos, size: node.nodeSize, attrs: node.attrs });
      });
      if (!hit.length) return;
      const { pos, size, attrs: old } = hit[0];
      const tr = editor.state.tr;
      if (attrs) tr.setNodeMarkup(pos, undefined, { ...old, ...attrs });
      else tr.delete(pos, pos + size);
      editor.view.dispatch(tr.setMeta("addToHistory", false));
    },
    [editor],
  );

  /** Uploads one image file and swaps its preview for the stored file's address. */
  const uploadInlineImage = useCallback(
    (file: File, uploadId: string, preview?: string) => {
      const abort = new AbortController();
      inlineUploads.current.set(uploadId, { size: file.size, abort, preview });
      setDocVersion((v) => v + 1);
      latest.current
        .upload({ ticketNumber: latest.current.ticketNumber, file, signal: abort.signal })
        .then((stored) => {
          uploadedImages.current.set(stored.url, stored.size);
          patchImage(uploadId, { src: stored.url, uploadId: null });
        })
        .catch((error: unknown) => {
          patchImage(uploadId, null);
          if (!abort.signal.aborted) setNotice(errorText(error, `${file.name || "The image"} couldn't be uploaded.`));
        })
        .finally(() => {
          if (preview) URL.revokeObjectURL(preview);
          inlineUploads.current.delete(uploadId);
          setDocVersion((v) => v + 1);
        });
    },
    [patchImage],
  );

  const totalBytes = useCallback((): number => {
    let bytes = chips.filter((c) => c.status !== "error").reduce((sum, c) => sum + c.size, 0);
    for (const { size } of inlineUploads.current.values()) bytes += size;
    editor?.state.doc.descendants((node) => {
      if (node.type.name === "image") bytes += uploadedImages.current.get(String(node.attrs.src ?? "")) ?? 0;
    });
    return bytes;
  }, [chips, editor]);

  /** Puts image files into the text at `pos` (or the cursor) and uploads them. */
  const insertImages = useCallback(
    (files: File[], pos?: number) => {
      if (!editor) return;
      let bytes = totalBytes();
      for (const file of files) {
        const problem = fileProblem(file, bytes);
        if (problem) {
          setNotice(problem);
          continue;
        }
        bytes += file.size;
        const uploadId = crypto.randomUUID();
        const preview = URL.createObjectURL(file);
        const at = pos ?? editor.state.selection.to;
        editor.chain().focus().insertContentAt(at, { type: "image", attrs: { src: preview, alt: "", uploadId } }).run();
        uploadInlineImage(file, uploadId, preview);
      }
    },
    [editor, totalBytes, uploadInlineImage],
  );

  // ----- Files as chips -----

  const addChips = useCallback(
    (files: File[]) => {
      let bytes = totalBytes();
      for (const file of files) {
        const key = crypto.randomUUID();
        const problem = fileProblem(file, bytes);
        if (problem) {
          setChips((list) => [...list, { key, filename: file.name, size: file.size, status: "error", error: problem }]);
          continue;
        }
        bytes += file.size;
        const abort = new AbortController();
        chipUploads.current.set(key, abort);
        setChips((list) => [...list, { key, filename: file.name, size: file.size, status: "uploading" }]);
        // Only while the chip's upload is still wanted; map() never adds a chip back.
        const update = (patch: Partial<Chip>) => {
          if (chipUploads.current.get(key) !== abort) return;
          setChips((list) => list.map((c) => (c.key === key ? { ...c, ...patch } : c)));
        };
        const finish = (patch: Partial<Chip>) => {
          update(patch);
          if (chipUploads.current.get(key) === abort) chipUploads.current.delete(key);
        };
        latest.current
          .upload({ ticketNumber: latest.current.ticketNumber, file, signal: abort.signal, onProgress: (progress) => update({ progress }) })
          .then((stored) => finish({ status: "done", id: stored.id, progress: undefined }))
          .catch((error: unknown) => finish({ status: "error", error: errorText(error, "Couldn't upload this file.") }));
      }
    },
    [totalBytes],
  );

  const removeChip = (key: string) => {
    chipUploads.current.get(key)?.abort();
    chipUploads.current.delete(key);
    setChips((list) => list.filter((c) => c.key !== key));
  };

  /** Paste, drop and the toolbar's buttons all end here. */
  const handleFiles = useCallback(
    (files: File[], pos?: number) => {
      setNotice(null);
      const images = files.filter(isInlineImage);
      const others = files.filter((f) => !isInlineImage(f));
      if (images.length) insertImages(images, pos);
      if (others.length) addChips(others);
    },
    [insertImages, addChips],
  );
  handleFilesRef.current = handleFiles;

  // Images that arrived in pasted HTML or a draft (web addresses, data: URLs,
  // another ticket's files) are copied into this ticket, so the reply only
  // ever points at its own uploads. Ones the browser can't read are dropped.
  useEffect(() => {
    if (!editor) return;
    const strays: { pos: number; src: string }[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== "image" || node.attrs.uploadId) return;
      const src = String(node.attrs.src ?? "");
      if (uploadedImages.current.has(src)) return;
      strays.push({ pos, src });
    });
    if (strays.length === 0) return;

    const tr = editor.state.tr;
    const jobs = strays.map(({ pos, src }) => {
      const uploadId = crypto.randomUUID();
      tr.setNodeAttribute(pos, "uploadId", uploadId);
      return { uploadId, src };
    });
    editor.view.dispatch(tr.setMeta("addToHistory", false));

    for (const { uploadId, src } of jobs) {
      const placeholder = new AbortController();
      inlineUploads.current.set(uploadId, { size: 0, abort: placeholder });
      void imageSourceToFile(src, placeholder.signal).then((file) => {
        const problem = file ? fileProblem(file, totalBytes()) : null;
        if (!file || problem) {
          inlineUploads.current.delete(uploadId);
          patchImage(uploadId, null);
          setNotice(problem ?? "A pasted image couldn't be copied. Save it, then drop the file in here.");
          setDocVersion((v) => v + 1);
          return;
        }
        uploadInlineImage(file, uploadId);
      });
    }
  }, [editor, docVersion, patchImage, uploadInlineImage, totalBytes]);

  // ----- Reporting the value -----

  useEffect(() => {
    if (!editor || !onChange) return;
    const empty = editor.isEmpty;
    onChange({
      bodyHtml: empty ? "" : editor.getHTML(),
      bodyText: empty ? "" : editor.getText({ blockSeparator: "\n\n" }).replace(/\n{3,}/g, "\n\n").trim(),
      attachmentIds: chips.filter((c) => c.status === "done" && c.id).map((c) => c.id as string),
      uploading: inlineUploads.current.size > 0 || chips.some((c) => c.status === "uploading"),
      totalBytes: totalBytes(),
    });
    // onChange is the parent's callback; a new function each render shouldn't re-run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, docVersion, chips, totalBytes]);

  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  // Cancel uploads that are still running when the box goes away.
  useEffect(() => {
    const uploads = inlineUploads.current;
    const chipUploadsNow = chipUploads.current;
    return () => {
      for (const { abort, preview } of uploads.values()) {
        abort.abort();
        if (preview) URL.revokeObjectURL(preview);
      }
      chipUploadsNow.forEach((abort) => abort.abort());
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => editor?.commands.focus("end"),
      clear: () => {
        editor?.commands.clearContent(true);
        // Every chip goes, refused and failed ones too, and no upload still
        // running can bring one back (see chipUploads).
        chipUploads.current.forEach((abort) => abort.abort());
        chipUploads.current.clear();
        setChips([]);
        setNotice(null);
      },
      setHtml: (html) => editor?.commands.setContent(normalisePastedHtml(html), { emitUpdate: true }),
      setMarkdown: (markdown) => editor?.commands.setContent(markdownToEditorHtml(markdown), { emitUpdate: true }),
      insertHtml: (html, range) => {
        if (!editor) return;
        const chain = editor.chain().focus();
        if (range) chain.deleteRange(range);
        chain.insertContent(normalisePastedHtml(html)).run();
        placeCursorAtMark(editor);
      },
    }),
    [editor],
  );

  const pickFiles = (input: HTMLInputElement | null) => input?.click();
  const onPicked = (event: React.ChangeEvent<HTMLInputElement>, asImages: boolean) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = ""; // so picking the same file again still fires
    if (asImages) handleFiles(files);
    else {
      // From the paperclip, everything is a chip, images too: the agent asked for an attachment.
      setNotice(null);
      addChips(files);
    }
  };

  return (
    <div
      className={cn("rich-reply relative rounded-lg border bg-background focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50", readOnly && "opacity-80", className)}
      data-dragging={dragging || undefined}
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={() => {
        dragDepth.current = 0;
        setDragging(false);
      }}
      // Dropping on the chips or the toolbar (outside the text) still attaches.
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDropCapture={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest(".tiptap")) return; // the editor's own drop handler places it in the text
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length === 0) return;
        e.preventDefault();
        handleFiles(files);
      }}
    >
      {editor && (
        <EditorToolbar
          editor={editor}
          disabled={readOnly}
          canAttach={uploadMode !== "none" || Boolean(uploadOverride)}
          onPickImage={() => pickFiles(imageInput.current)}
          onPickFiles={() => pickFiles(fileInput.current)}
          linkOpen={linkOpen}
          onLinkOpenChange={setLinkOpen}
          onCanned={onCannedRequest}
          onSaveCanned={onSaveCanned}
        />
      )}
      <div className="relative">
        {placeholder && (!editor || editor.isEmpty) && (
          <p aria-hidden className="pointer-events-none absolute left-3 top-2.5 text-[0.9rem] leading-relaxed text-muted-foreground">
            {placeholder}
          </p>
        )}
        <EditorContent editor={editor} className="max-h-[28rem] overflow-y-auto" />
        {/* Before the editor starts (first paint), keep the box's height so nothing jumps. */}
        {!editor && <div className="min-h-[7.5rem]" />}
      </div>

      {chips.length > 0 && (
        <ul aria-label="Attached files" className="flex flex-wrap gap-2 border-t px-2 py-2">
          {chips.map((chip) => (
            <AttachmentChip
              key={chip.key}
              filename={chip.filename}
              size={chip.size}
              status={chip.status}
              progress={chip.progress}
              error={chip.error}
              onRemove={() => removeChip(chip.key)}
            />
          ))}
        </ul>
      )}
      <p role="status" aria-live="polite" className={cn("px-3 text-[0.75rem] text-destructive", notice ? "pb-2" : "sr-only")}>
        {notice}
      </p>

      <input ref={imageInput} type="file" accept={IMAGE_TYPES} multiple hidden tabIndex={-1} onChange={(e) => onPicked(e, true)} />
      <input ref={fileInput} type="file" multiple hidden tabIndex={-1} onChange={(e) => onPicked(e, false)} />
    </div>
  );
});

/** Markdown (an AI draft) to the HTML the editor reads, through the same clean-up as a paste. */
export function markdownToEditorHtml(markdown: string): string {
  return normalisePastedHtml(renderMarkdown(markdown));
}

type EditorInstance = NonNullable<ReturnType<typeof useEditor>>;

/** The "/shortcut" just before the cursor, if there is one: a slash at the start of the line or after a space. */
function slashAt(editor: EditorInstance): SlashState | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if ($from.parent.type.spec.code) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
  const match = /(?:^|\s)\/([a-z0-9-]{0,40})$/i.exec(before);
  if (!match) return null;
  const from = $from.pos - match[1].length - 1;
  try {
    const at = editor.view.coordsAtPos(from);
    return { query: match[1], from, to: $from.pos, left: at.left, top: at.top, bottom: at.bottom };
  } catch {
    return null;
  }
}

/** After inserting a canned response: drop its cursor mark and put the cursor there. */
function placeCursorAtMark(editor: EditorInstance) {
  let found: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.isText && node.text?.includes(CURSOR_MARK)) found = pos + node.text.indexOf(CURSOR_MARK);
  });
  if (found === null) return;
  const at: number = found;
  editor.chain().deleteRange({ from: at, to: at + CURSOR_MARK.length }).setTextSelection(at).focus().run();
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

