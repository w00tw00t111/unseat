// A search snippet with the matched words highlighted.
//
// Postgres marks matches as [[word]]. We split on those markers and let React
// render plain text, so article content can never inject HTML here.

export function Snippet({ text }: { text: string }) {
  const parts = text.split(/(\[\[[^\]]*\]\])/g).filter(Boolean);
  return (
    <span className="line-clamp-2 text-[0.8rem] leading-snug text-muted-foreground">
      {parts.map((part, i) =>
        part.startsWith("[[") && part.endsWith("]]") ? (
          <mark key={i} className="rounded-sm bg-warning-soft px-0.5 text-foreground">
            {part.slice(2, -2)}
          </mark>
        ) : (
          <span key={i}>{part.replace(/[#*`]/g, "")}</span>
        ),
      )}
    </span>
  );
}
