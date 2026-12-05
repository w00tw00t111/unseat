"use client";

// A small "i" next to a number that opens its plain-words definition. A
// popover rather than a tooltip, so it works with a tap on a phone and with
// the keyboard.

import { Popover } from "@base-ui/react/popover";
import { Info } from "lucide-react";

export function MetricHelp({ label, help }: { label: string; help: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`What "${label}" means`}
        // A small icon, with a 44px tap area around it on phones.
        className="relative -m-1 inline-grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors after:absolute after:-inset-2.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-popup-open:text-foreground sm:after:inset-0"
      >
        <Info aria-hidden className="size-3.5" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={6} className="isolate z-50">
          <Popover.Popup className="w-72 max-w-[calc(100vw-2rem)] origin-(--transform-origin) rounded-lg bg-popover p-3 text-[0.8rem] leading-snug text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <Popover.Title className="mb-1 font-medium">{label}</Popover.Title>
            <Popover.Description className="text-muted-foreground">{help}</Popover.Description>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
