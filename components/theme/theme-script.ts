// Light and dark mode.
//
// The choice ("system", "light" or "dark") is kept in localStorage. The inline
// script below runs in <head> before the page paints and sets the `dark` class
// on <html>, so the first frame already has the right colours.

export const THEME_STORAGE_KEY = "unseat-theme";

export type ThemeChoice = "system" | "light" | "dark";

export const THEME_INIT_SCRIPT = `(function () {
  try {
    var choice = localStorage.getItem("${THEME_STORAGE_KEY}") || "system";
    var dark = choice === "dark" || (choice === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  } catch (e) {}
})();`;
