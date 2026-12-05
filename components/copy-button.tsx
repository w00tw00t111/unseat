"use client";

// Copies a value to the clipboard and confirms with a short "Copied" state.
// The two labels crossfade with a light blur so the swap reads as one change.

import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // Clipboard blocked (http, permissions): the value stays visible to select by hand.
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? "Copied" : label}
      className={cn(
        "press relative inline-flex h-10 min-w-[5.5rem] sm:h-8 items-center justify-center gap-1.5 rounded-md border bg-card px-2.5 text-xs font-medium outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring",
        "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "inline-flex items-center gap-1.5 transition-[opacity,filter] duration-200",
          copied ? "opacity-0 blur-[2px]" : "opacity-100 blur-0",
        )}
      >
        <Copy className="size-3.5" /> {label}
      </span>
      <span
        aria-hidden
        className={cn(
          "absolute inset-0 inline-flex items-center justify-center gap-1.5 text-success transition-[opacity,filter] duration-200",
          copied ? "opacity-100 blur-0" : "opacity-0 blur-[2px]",
        )}
      >
        <Check className="size-3.5" /> Copied
      </span>
    </button>
  );
}
