"use client";

// The "Show images" bar on one received message, and the hook that holds
// whether this message's remote images are on. Off for every message until
// an agent clicks; nothing is remembered between visits, so a newer email
// from the same sender is blocked again.

import { ImageOff } from "lucide-react";
import { useMemo, useState } from "react";
import { countRemoteImages, messageFrameCsp, withRemoteImages } from "./remote-images";

/** For the message view: the HTML and CSP to render, and the bar's state. */
export function useRemoteImages(html: string) {
  const [shown, setShown] = useState(false);
  const count = useMemo(() => countRemoteImages(html), [html]);
  return {
    /** HTML for the frame: remote images on only after show(). */
    html: shown ? withRemoteImages(html) : html,
    csp: messageFrameCsp(shown),
    blockedCount: shown ? 0 : count,
    show: () => setShown(true),
  };
}

export function ShowImagesBar({ count, onShow }: { count: number; onShow: () => void }) {
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-secondary/70 px-3 py-1.5 text-[0.78rem] text-muted-foreground">
      <p className="flex items-center gap-1.5">
        <ImageOff aria-hidden className="size-3.5 shrink-0" />
        {count === 1 ? "1 image from the web is hidden" : `${count} images from the web are hidden`}, so the sender can&apos;t tell you opened this.
      </p>
      <button
        type="button"
        onClick={onShow}
        className="press -my-1 inline-flex h-11 items-center rounded-md px-2 font-medium text-link outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-link/10"
      >
        Show images
      </button>
    </div>
  );
}
