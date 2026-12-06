// What a BI tool needs to connect: host, port, database, user, SSL. Pure.
//
// Derived from the app's own database URL, but never its user or password:
// the BI tool logs in as the read-only reporting role instead.

export type ConnectionDetails = {
  host: string;
  port: number;
  /** "host:port", the form Power BI's PostgreSQL "Server" box takes. */
  server: string;
  database: string;
  user: string;
  /** False only for a local, unencrypted database (a laptop demo). */
  sslRequired: boolean;
  /**
   * True when the host only makes sense inside the app's own network
   * (localhost, or a Docker service name like `db`). The admin needs the
   * address the server is reachable at from Power BI instead.
   */
  hostIsInternal: boolean;
};

function isInternalHost(host: string): boolean {
  if (host === "localhost" || host === "::1" || host === "[::1]" || host.startsWith("127.")) return true;
  // No dot and not an IP: a Docker or Kubernetes service name.
  return !host.includes(".") && !host.includes(":");
}

/**
 * Builds the connection details from the unpooled URL (falling back to the
 * pooled one). Returns null when no database URL is set.
 */
export function connectionDetails(
  env: { DATABASE_URL?: string; DATABASE_URL_UNPOOLED?: string },
  database: string,
  user: string,
): ConnectionDetails | null {
  const raw = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  // Neon's pooled host has "-pooler" in its first label. BI sessions suit a
  // direct connection better than PgBouncer's transaction mode, so point at
  // the direct host even when only the pooled URL is set.
  const host = url.hostname.replace(/^([^.]+)-pooler\./, "$1.");
  const port = url.port ? Number(url.port) : 5432;
  const hostIsInternal = isInternalHost(host);
  const sslRequired = !hostIsInternal && url.searchParams.get("sslmode") !== "disable";
  return { host, port, server: `${host}:${port}`, database, user, sslRequired, hostIsInternal };
}
