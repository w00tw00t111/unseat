// Models write Markdown, but replies are plain-text email, and the ticket
// page shows message bodies as plain text too. So AI answers and drafts are
// turned into readable plain text before they're stored: no **stars**,
// backticks or [link](url) brackets for the customer to wade through.
// Line breaks and list markers ("1.", "-") are kept, since they read fine.

export function toEmailText(markdown: string): string {
  return markdown
    .replace(/\r\n/g, "\n")
    .replace(/```[a-z]*\n?([\s\S]*?)```/gi, "$1") // code fences: keep the code
    .replace(/^#{1,6}\s+/gm, "") // headings
    .replace(/^>\s?/gm, "") // quotes
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, text: string, url: string) => (text === url ? url : `${text} (${url})`))
    .replace(/(\*\*|__)(.+?)\1/g, "$2") // bold
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?:;]|$)/gm, "$1$2") // italic
    .replace(/`([^`\n]+)`/g, "$1") // inline code
    .replace(/^(\s*)[*+]\s+/gm, "$1- ") // bullets as "-"
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
