"use client";

// A three-way switch: follow the system, or force light or dark.
// Colours swap instantly (no fade): a theme change is a state change the user
// asked for, and a slow crossfade of every surface feels sluggish.

import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { THEME_STORAGE_KEY, type ThemeChoice } from "./theme-script";

const OPTIONS: { value: ThemeChoice; label: string; Icon: typeof Sun }[] = [
  { value: "system", label: "Use system theme", Icon: Monitor },
  { value: "light", label: "Use light theme", Icon: Sun },
  { value: "dark", label: "Use dark theme", Icon: Moon },
];

function applyTheme(choice: ThemeChoice) {
  const dark =
    choice === "dark" || (choice === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  // Pause colour transitions for one frame so every surface switches together.
  root.classList.add("theme-switching");
  root.classList.toggle("dark", dark);
  requestAnimationFrame(() => root.classList.remove("theme-switching"));
}

function readChoice(): ThemeChoice {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

export function ThemeSwitcher({ className }: { className?: string }) {
  // Null until mounted: the server can't know the saved choice.
  const [choice, setChoice] = useState<ThemeChoice | null>(null);

  useEffect(() => {
    // Read the saved choice once the browser is available.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setChoice(readChoice());
  }, []);

  // While following the system, react when the OS switches light/dark.
  useEffect(() => {
    if (choice !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [choice]);

  function choose(next: ThemeChoice) {
    setChoice(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Private mode: the choice lasts for this page only.
    }
    applyTheme(next);
  }

  return (
    <div
      role="group"
      aria-label="Theme"
      className={cn("inline-flex items-center gap-0.5 rounded-lg border bg-card p-0.5", className)}
    >
      {OPTIONS.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          aria-label={label}
          aria-pressed={choice === value}
          title={label}
          onClick={() => choose(value)}
          className={cn(
            "press grid size-10 place-items-center rounded-md sm:size-7 text-muted-foreground outline-none",
            "focus-visible:ring-2 focus-visible:ring-ring",
            "[@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
            choice === value && "bg-secondary text-foreground",
          )}
        >
          <Icon className="size-3.5" aria-hidden />
        </button>
      ))}
    </div>
  );
}
