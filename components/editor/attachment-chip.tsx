// One file as a small chip: an icon or thumbnail, the name, the size, and
// either a remove button (in the reply box) or a link to the file (on a
// received or sent message). Shared by the editor and the message view, so a
// file looks the same before and after it's sent.

import "./editor.css";
import { AlertTriangle, FileText, Loader2, X } from "lucide-react";
import { formatBytes } from "@/lib/attachments/rules";
import { cn } from "@/lib/utils";

export type ChipStatus = "uploading" | "done" | "error";

type AttachmentChipProps = {
  filename: string;
  size: number;
  /** Shown as a small thumbnail (images that may display in the page). */
  thumbnailUrl?: string;
  /** Where the file opens or downloads. Omit while it uploads. */
  href?: string;
  status?: ChipStatus;
  /** 0..1 while uploading, when the upload reports progress. */
  progress?: number;
  error?: string;
  /** A received file that can run code: warn, offer download only. */
  blocked?: boolean;
  onRemove?: () => void;
};

export function AttachmentChip({ filename, size, thumbnailUrl, href, status = "done", progress, error, blocked, onRemove }: AttachmentChipProps) {
  const failed = status === "error";
  const detail = failed ? error : blocked ? "May be harmful. Download only." : status === "uploading" ? uploadingText(progress, size) : formatBytes(size);

  const icon =
    status === "uploading" ? (
      <Loader2 aria-hidden className="size-4 animate-spin text-muted-foreground motion-reduce:animate-none" />
    ) : failed || blocked ? (
      <AlertTriangle aria-hidden className={cn("size-4", failed ? "text-destructive" : "text-warning")} />
    ) : thumbnailUrl ? (
      // The thumbnail is decoration: the name next to it says what the file is.
      // eslint-disable-next-line @next/next/no-img-element -- a staff-only file URL, not a static asset next/image can optimise
      <img src={thumbnailUrl} alt="" loading="lazy" className="size-8 rounded object-cover" />
    ) : (
      <FileText aria-hidden className="size-4 text-muted-foreground" />
    );

  const label = (
    <>
      <span className={cn("grid shrink-0 place-items-center", thumbnailUrl && !failed && status === "done" && !blocked ? "size-8" : "size-8 rounded bg-secondary")}>{icon}</span>
      <span className="min-w-0">
        <span className="block truncate text-[0.82rem] font-medium">{filename}</span>
        <span className={cn("block text-[0.72rem]", failed ? "break-words" : "truncate", failed ? "text-destructive" : blocked ? "text-warning" : "text-muted-foreground")}>{detail}</span>
      </span>
    </>
  );

  return (
    <li
      className={cn(
        "relative flex max-w-full min-w-0 items-center gap-2 rounded-lg border bg-background py-1 pl-1",
        // A problem gets room to be read in full; a normal chip stays compact.
        failed ? "sm:max-w-md" : "sm:max-w-72",
        // Only chips the agent just added animate in; a message's files are simply there.
        onRemove ? "chip-enter pr-1" : "pr-3",
        failed && "border-destructive/40",
        blocked && "border-warning/50",
      )}
    >
      {href && status === "done" ? (
        <a
          href={href}
          // Blocked kinds are only ever downloaded, never opened in the page.
          {...(blocked ? { download: filename } : { target: "_blank", rel: "noopener" })}
          className="flex min-w-0 items-center gap-2 rounded outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`${blocked ? "Download" : "Open"} ${filename}, ${formatBytes(size)}${blocked ? ", may be harmful" : ""}`}
        >
          {label}
        </a>
      ) : (
        <span className="flex min-w-0 items-center gap-2">{label}</span>
      )}
      {status === "uploading" && progress !== undefined && (
        <span aria-hidden className="absolute inset-x-2 bottom-0.5 h-0.5 overflow-hidden rounded-full bg-secondary">
          <span className="block h-full origin-left bg-primary transition-transform duration-200" style={{ transform: `scaleX(${progress})` }} />
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${filename}`}
          className="press -my-1 grid size-11 shrink-0 place-items-center rounded-md text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:size-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
        >
          <X aria-hidden className="size-4" />
        </button>
      )}
    </li>
  );
}

function uploadingText(progress: number | undefined, size: number): string {
  return progress === undefined ? `Uploading · ${formatBytes(size)}` : `Uploading ${Math.round(progress * 100)}% · ${formatBytes(size)}`;
}
