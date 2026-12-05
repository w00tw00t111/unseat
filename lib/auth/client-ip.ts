// Which IP address a request really came from, for sign-in rate limits.
//
// Any client can send an X-Forwarded-For header saying anything, so a
// forwarded address only counts when the operator has told us which proxy
// put it there. proxy.ts works the address out here on every request and
// passes it on in one internal header (CLIENT_IP_HEADER_NAME), always
// overwriting or removing whatever the client sent; Better Auth reads only
// that header (lib/auth/auth.ts).
//
// Where the address comes from, first match wins:
// 1. CLIENT_IP_HEADER: a header your proxy sets and overwrites (e.g. cf-connecting-ip).
// 2. On Vercel: x-vercel-forwarded-for, which Vercel sets itself.
// 3. TRUSTED_PROXIES: walk X-Forwarded-For from the right, past your proxies.
//    It takes a hop count ("1": one proxy in front, like Azure Container Apps'
//    ingress, which appends the client's address), proxy addresses or ranges
//    ("10.0.0.5, 10.1.0.0/16"), or both ("1, 10.1.0.0/16").
// 4. Nothing configured: no address. Everyone shares one rate-limit bucket,
//    and /settings/status says so (never a client's own claim).

import { BlockList, isIP } from "node:net";

/** The internal header proxy.ts sets; clients can never supply it. */
export const CLIENT_IP_HEADER_NAME = "x-unseat-client-ip";

export type ClientIpConfig = {
  onVercel: boolean;
  /** A header your proxy sets with the client's address, lower case. */
  clientIpHeader: string | null;
  /** How many proxies sit in front of the app (each appends to X-Forwarded-For). */
  proxyHops: number;
  /** Addresses of your own proxies, skipped when walking X-Forwarded-For. */
  trustedProxies: BlockList | null;
};

export type ClientIpSource = "header" | "vercel" | "proxies" | "shared";

/** Reads the configuration from the environment. Invalid entries are reported, not guessed. */
export function clientIpConfigFromEnv(env: Record<string, string | undefined> = process.env): ClientIpConfig & { invalid: string[] } {
  let proxyHops = 0;
  const list = new BlockList();
  let hasRanges = false;
  const invalid: string[] = [];
  for (const entry of (env.TRUSTED_PROXIES ?? "").split(",").map((e) => e.trim()).filter(Boolean)) {
    if (/^\d+$/.test(entry)) {
      proxyHops = Number(entry);
      continue;
    }
    const [address, prefix] = entry.split("/");
    const family = isIP(address);
    const bits = prefix === undefined ? (family === 6 ? 128 : 32) : Number(prefix);
    if (!family || !Number.isInteger(bits) || bits < 0 || bits > (family === 6 ? 128 : 32)) {
      invalid.push(entry);
      continue;
    }
    list.addSubnet(address, bits, family === 6 ? "ipv6" : "ipv4");
    hasRanges = true;
  }
  return {
    onVercel: env.VERCEL === "1",
    clientIpHeader: env.CLIENT_IP_HEADER?.trim().toLowerCase() || null,
    proxyHops,
    trustedProxies: hasRanges ? list : null,
    invalid,
  };
}

export function clientIpSource(config: ClientIpConfig): ClientIpSource {
  if (config.clientIpHeader) return "header";
  if (config.onVercel) return "vercel";
  if (config.proxyHops > 0 || config.trustedProxies) return "proxies";
  return "shared";
}

function isTrustedProxy(ip: string, config: ClientIpConfig): boolean {
  return !!config.trustedProxies?.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

/** The client's address from a forwarded chain, skipping the proxies we trust; null if unsure. */
function fromChain(value: string, config: ClientIpConfig): string | null {
  const hops = value.split(",").map((part) => part.trim());
  if (hops.some((ip) => !isIP(ip))) return null;
  // The last proxy appended the address it saw; each extra counted proxy
  // in front of it appended one more entry to the right.
  let index = hops.length - Math.max(config.proxyHops, 1);
  while (index >= 0 && isTrustedProxy(hops[index], config)) index--;
  return index >= 0 ? hops[index] : null;
}

/** A header that should hold exactly one address. */
function single(value: string | null): string | null {
  const ip = value?.trim() ?? "";
  return isIP(ip) ? ip : null;
}

export function getClientIp(headers: Headers, config: ClientIpConfig): string | null {
  switch (clientIpSource(config)) {
    case "header": {
      const value = headers.get(config.clientIpHeader!);
      if (value?.includes(",")) return config.proxyHops > 0 || config.trustedProxies ? fromChain(value, config) : null;
      return single(value);
    }
    case "vercel":
      return single(headers.get("x-vercel-forwarded-for"));
    case "proxies": {
      const value = headers.get("x-forwarded-for");
      return value ? fromChain(value, config) : null;
    }
    case "shared":
      return null;
  }
}
