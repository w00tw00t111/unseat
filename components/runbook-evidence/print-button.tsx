"use client";

// Opens the browser's print dialog, where "Save as PDF" makes the file to
// keep. A plain button rather than a PDF library: browsers already do this
// well, and it keeps one less dependency (Rule 13).

import { Printer } from "lucide-react";

export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-[0.85rem] font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 print:hidden [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85"
    >
      <Printer aria-hidden className="size-4" />
      Print or save as PDF
    </button>
  );
}
