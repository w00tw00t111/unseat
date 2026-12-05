"use client";

// The width a chart has to draw in, kept up to date as the window resizes,
// so SVG text stays crisp at its real size instead of being stretched.

import { useEffect, useRef, useState } from "react";

export function useWidth<T extends HTMLElement>(initial = 720, min = 280) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(min, Math.round(entry.contentRect.width))));
    observer.observe(el);
    return () => observer.disconnect();
  }, [min]);
  return [ref, width] as const;
}
