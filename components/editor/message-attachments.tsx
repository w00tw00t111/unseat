// The files on one message, as chips under it.
//
// Every file is listed, inline images too: the timeline shows the plain text
// first, where inline images don't appear, so the chip is how an agent sees
// them. Images that may display in the page get a thumbnail. Files that can
// run code are kept but flagged, and offered only as a download.

import { isDisplayableImage } from "@/lib/attachments/rules";
import { AttachmentChip } from "./attachment-chip";

/** The attachment fields the message view gets from the tickets service. */
export type MessageAttachment = {
  id: string;
  filename: string;
  size: number;
  contentType: string;
  url: string;
  inline: boolean;
  blocked: boolean;
};

export function MessageAttachments({ attachments }: { attachments: MessageAttachment[] }) {
  if (attachments.length === 0) return null;
  // Ordinary attachments first; inline images (already in the formatted view) after.
  const ordered = [...attachments].sort((a, b) => Number(a.inline) - Number(b.inline));
  return (
    <ul aria-label={attachments.length === 1 ? "1 attached file" : `${attachments.length} attached files`} className="mt-3 flex flex-wrap gap-2">
      {ordered.map((file) => (
        <AttachmentChip
          key={file.id}
          filename={file.filename}
          size={file.size}
          href={file.url}
          blocked={file.blocked}
          thumbnailUrl={!file.blocked && isDisplayableImage({ filename: file.filename, contentType: file.contentType }) ? file.url : undefined}
        />
      ))}
    </ul>
  );
}
