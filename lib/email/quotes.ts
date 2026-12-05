// Strip quoted history from a plain-text email reply.
//
// When someone replies, their mail client pastes the whole earlier thread
// below their answer. The timeline only needs the new part, and an agent's
// emailed reply must not resend the full history to the requester. The full
// text is always kept in the database; this is for display and sending only.

/** Lines that start the quoted part of a reply, in common mail clients. */
const QUOTE_HEADERS: RegExp[] = [
  /^On .{1,200}wrote:\s*$/, // Gmail, Apple Mail: "On Mon, 1 Dec 2026, Ann <a@x> wrote:"
  /^-{2,}\s*Original Message\s*-{2,}/i, // Outlook (older)
  /^_{20,}\s*$/, // Outlook separator line
  /^From:\s.+$/, // Outlook "From: ... Sent: ..." block, checked with the next line below
  /^-{2,}\s*Forwarded message\s*-{2,}/i,
];

export function stripQuotedText(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let cut = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith(">")) {
      cut = i;
      break;
    }
    // Gmail sometimes wraps "On ... wrote:" over two lines; join and retest.
    const joined = `${line} ${lines[i + 1]?.trim() ?? ""}`;
    if (line.startsWith("On ") && QUOTE_HEADERS[0].test(joined)) {
      cut = i;
      break;
    }
    const header = QUOTE_HEADERS.findIndex((pattern) => pattern.test(line));
    if (header === -1) continue;
    // "From:" alone is too common in normal text; only treat it as a quote
    // header when an Outlook-style "Sent:" / "Date:" line follows.
    if (QUOTE_HEADERS[header].source.startsWith("^From:")) {
      const next = lines[i + 1]?.trim() ?? "";
      if (!/^(Sent|Date):\s/i.test(next)) continue;
    }
    cut = i;
    break;
  }

  const visible = lines.slice(0, cut).join("\n").trim();
  // If everything was "quoted", show the whole thing rather than nothing.
  return visible || text.trim();
}
