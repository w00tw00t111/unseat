// Rules for files: how big, which kinds are dangerous, which images may show
// in the page. One list for the server checks, the download route and the
// browser's early warnings, so they always agree.
//
// Plain functions with no imports: safe to use in client components too.

/** Largest single file an agent may attach. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Largest total of all files on one message. */
export const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;

/** Most files on one message. */
export const MAX_FILES_PER_MESSAGE = 20;

/**
 * Files that can run code when opened. Agents can't send them; received ones
 * are kept but only offered as a download, with a warning.
 */
export const BLOCKED_EXTENSIONS = [
  "exe", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "js", "jar", "dll", "sys", "lnk", "hta", "html", "htm",
] as const;

const BLOCKED_TYPES = new Set([
  "application/x-msdownload",
  "application/x-msdos-program",
  "application/x-msi",
  "application/x-ms-installer",
  "application/x-bat",
  "application/x-sh",
  "application/x-powershell",
  "application/javascript",
  "text/javascript",
  "application/x-javascript",
  "application/java-archive",
  "application/x-java-archive",
  "application/hta",
  "application/x-ms-shortcut",
  "text/html",
  "application/xhtml+xml",
  "text/vbscript",
]);

/** Images the browser may show in the page. SVG is never one: it can carry script. */
export const DISPLAYABLE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

export type FileInfo = { filename: string; contentType: string };

/** "Report.PDF" -> "pdf"; "" when there's no extension. */
export function extensionOf(filename: string): string {
  const match = /\.([A-Za-z0-9]+)\s*$/.exec(filename);
  return match ? match[1].toLowerCase() : "";
}

/** The media type without parameters, lower-cased: "Text/HTML; charset=utf-8" -> "text/html". */
function baseType(contentType: string): string {
  return contentType.split(";")[0].trim().toLowerCase();
}

/** True for files that could run code: checked by extension and by type. */
export function isBlockedFile(file: FileInfo): boolean {
  const ext = extensionOf(file.filename);
  return (BLOCKED_EXTENSIONS as readonly string[]).includes(ext) || BLOCKED_TYPES.has(baseType(file.contentType));
}

/** True for png, jpeg, gif and webp images that aren't blocked: these may display inline. */
export function isDisplayableImage(file: FileInfo): boolean {
  return (DISPLAYABLE_IMAGE_TYPES as readonly string[]).includes(baseType(file.contentType)) && !isBlockedFile(file);
}

/**
 * True when the download route may show this type in the page (png, jpeg,
 * gif, webp). Everything else, SVG included, is served as a download.
 */
export function displaysInline(contentType: string): boolean {
  return (DISPLAYABLE_IMAGE_TYPES as readonly string[]).includes(baseType(contentType));
}

/** "2.4 MB", "830 KB", "120 B": for messages and chips. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/**
 * Why a set of files can't be sent together, one sentence per problem, or an
 * empty list when they can. Used before sending and, earlier, in the browser.
 */
export function outgoingFileIssues(files: (FileInfo & { size: number })[]): string[] {
  const issues: string[] = [];
  if (files.length > MAX_FILES_PER_MESSAGE) issues.push(`Attach at most ${MAX_FILES_PER_MESSAGE} files to one message.`);
  for (const file of files) {
    if (isBlockedFile(file)) issues.push(`"${file.filename}" can't be sent: files of this kind can run code.`);
    else if (file.size > MAX_FILE_BYTES) issues.push(`"${file.filename}" is ${formatBytes(file.size)}. Files can be up to ${formatBytes(MAX_FILE_BYTES)}.`);
  }
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (total > MAX_MESSAGE_BYTES) issues.push(`These files add up to ${formatBytes(total)}. One message can carry up to ${formatBytes(MAX_MESSAGE_BYTES)}.`);
  return issues;
}
