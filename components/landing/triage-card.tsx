// The small live card over the hero screenshot. It replays, on a loop, what
// the AI does to the ticket in the picture: each row lights up as its value
// is set, ending with the hand-off to a person. Every word stays readable;
// only the highlight moves.
//
// The loop is pure CSS (see landing.css). The pause control is a real
// checkbox, so it works with a keyboard and without any script.

import { Check, Pause } from "lucide-react";

const ROWS = [
  { label: "Category", value: "Hardware" },
  { label: "Priority", value: "High" },
  { label: "Device type", value: "Laptop" },
  { label: "Draft reply", value: "Written" },
  { label: "Next step", value: "Agent reviews" },
];

export function TriageCard() {
  return (
    <div className="triage-card w-72 rounded-xl border bg-card/95 p-4 shadow-[0_18px_40px_-20px_rgb(11_12_14/0.45)] backdrop-blur dark:shadow-[0_18px_40px_-20px_rgb(0_0_0/0.9)]">
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm font-medium">
          <span className="triage-dot size-2 rounded-full bg-primary dark:bg-link" aria-hidden="true" />
          AI triage on #12
        </p>
        <label className="relative -my-2 -mr-2 inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground has-[:checked]:bg-accent has-[:checked]:text-foreground">
          <input type="checkbox" className="triage-pause sr-only" />
          <Pause className="size-4" aria-hidden="true" />
          <span className="sr-only">Pause the animation</span>
        </label>
      </div>
      <ul className="mt-3 space-y-1.5 text-sm">
        {ROWS.map((row) => (
          <li key={row.label} className="triage-row flex items-center justify-between gap-3 rounded-md bg-muted px-2.5 py-1.5">
            <span className="text-muted-foreground">{row.label}</span>
            <span className="flex items-center gap-1.5 font-medium">
              {row.value}
              <Check className="triage-tick size-3.5 text-primary dark:text-link" aria-hidden="true" />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
