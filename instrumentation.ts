// Runs once when the server starts (Next.js instrumentation hook).
//
// STRICT_SECRETS=1 means "refuse to start without a real APP_SECRET"
// (prod spec Section 14). Checking here stops the server at boot, instead of
// failing on the first request.

export async function register() {
  // Only the Node.js server: the check uses Node APIs (process.exit).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const strict = await import("@/lib/crypto/strict");
    strict.enforceStrictSecretsOrExit();
  }
}
