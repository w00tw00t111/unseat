// STRICT_SECRETS=1: refuse to run without a real APP_SECRET (prod spec
// Section 14). Kept free of database and "server-only" imports so the
// startup hook (instrumentation.ts) can load it safely.

/** Thrown when STRICT_SECRETS=1 and APP_SECRET is missing. */
export class MissingAppSecret extends Error {
  constructor() {
    super("STRICT_SECRETS=1 is set but APP_SECRET is missing. Set APP_SECRET (32+ random characters) and restart.");
    this.name = "MissingAppSecret";
  }
}

export function envAppSecret(): string | null {
  return process.env.APP_SECRET?.trim() || null;
}

export function strictSecretsOn(): boolean {
  return process.env.STRICT_SECRETS === "1";
}

/** Throws in strict mode when APP_SECRET is missing. Called at server start. */
export function assertStrictSecrets(): void {
  if (strictSecretsOn() && !envAppSecret()) throw new MissingAppSecret();
}

/**
 * For the startup hook: in strict mode without APP_SECRET, print why and stop
 * the process. (A thrown error alone would only make every request fail with
 * a 500 while the server kept running.) Lives here, not in
 * instrumentation.ts, because that file is also compiled for the Edge runtime,
 * where process.exit doesn't exist.
 */
export function enforceStrictSecretsOrExit(): void {
  try {
    assertStrictSecrets();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
