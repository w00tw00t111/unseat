// Where to send someone after they sign in (?next=/tickets/42).
//
// Only paths on this site are allowed. Anything else ("https://evil.example",
// "//evil.example", "/\evil") would turn the sign-in page into an open
// redirect, so it falls back to the inbox.

export const DEFAULT_AFTER_SIGN_IN = "/tickets";

export function safeNextPath(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_AFTER_SIGN_IN;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return DEFAULT_AFTER_SIGN_IN;
  // Never bounce back to the sign-in page itself.
  if (value === "/login" || value.startsWith("/login?") || value.startsWith("/login/")) return DEFAULT_AFTER_SIGN_IN;
  return value;
}
