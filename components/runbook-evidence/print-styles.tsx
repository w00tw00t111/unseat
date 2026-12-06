// Print rules for the evidence report, kept with the report instead of in
// the global stylesheet because only this page needs them.
//
// - Everything on the page that isn't the report or one of its ancestors
//   (the navigation, banners, the toolbar) is hidden, so the printout is the
//   document alone. :has() lets this page do it without the shared layout
//   knowing about printing.
// - The colour tokens are reset to black on white inside the report, so a
//   dark-mode screen still prints a readable, toner-friendly page.
// - Rows never split across pages, and a section heading never ends a page.

const CSS = `
@media print {
  @page { margin: 12mm; }
  html, body { background: #fff !important; }
  body:has(#evidence-report) *:not(:has(#evidence-report)):not(#evidence-report):not(#evidence-report *) { display: none !important; }
  #evidence-report {
    --background: #fff; --foreground: #000; --card: #fff; --card-foreground: #000;
    --muted: #fff; --muted-foreground: #404040; --secondary: #fff; --border: #b5b5b5;
    --success: #000; --success-soft: #fff; --destructive: #000; --warning: #000; --link: #000;
    color: #000; background: #fff; max-width: none; margin: 0;
    /* Plus the @page margin: about 16mm of white at every edge. Kept as padding too, so text never touches the edge even where @page margins are ignored. */
    padding: 4mm;
  }
  #evidence-report tr, #evidence-report li { break-inside: avoid; }
  #evidence-report h2 { break-after: avoid; }
  #evidence-report thead { display: table-header-group; }
}
`;

export function EvidencePrintStyles() {
  return <style>{CSS}</style>;
}
