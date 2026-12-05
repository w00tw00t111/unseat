import { describe, expect, it } from "vitest";
import { clientIpConfigFromEnv, clientIpSource, getClientIp } from "./client-ip";

const headers = (values: Record<string, string>) => new Headers(values);
const config = (env: Record<string, string>) => clientIpConfigFromEnv(env);

describe("getClientIp", () => {
  it("never trusts a client's own X-Forwarded-For when nothing is configured", () => {
    const none = config({});
    expect(clientIpSource(none)).toBe("shared");
    expect(getClientIp(headers({ "x-forwarded-for": "203.0.113.7" }), none)).toBeNull();
    expect(getClientIp(headers({ "x-forwarded-for": "203.0.113.7, 198.51.100.2" }), none)).toBeNull();
    expect(getClientIp(headers({ "x-real-ip": "203.0.113.7" }), none)).toBeNull();
  });

  it("on Azure Container Apps (one proxy that appends), takes the rightmost address", () => {
    const aca = config({ TRUSTED_PROXIES: "1" });
    expect(clientIpSource(aca)).toBe("proxies");
    // The client sent nothing: the ingress added the real address.
    expect(getClientIp(headers({ "x-forwarded-for": "198.51.100.2" }), aca)).toBe("198.51.100.2");
    // The client tried to spoof: its claim stays on the left, ignored.
    expect(getClientIp(headers({ "x-forwarded-for": "203.0.113.7, 198.51.100.2" }), aca)).toBe("198.51.100.2");
  });

  it("behind your own proxies, skips their addresses from the right", () => {
    const nginx = config({ TRUSTED_PROXIES: "10.0.0.5, 10.1.0.0/16" });
    expect(getClientIp(headers({ "x-forwarded-for": "203.0.113.7, 198.51.100.2, 10.1.4.4" }), nginx)).toBe("198.51.100.2");
    expect(getClientIp(headers({ "x-forwarded-for": "198.51.100.2, 10.0.0.5" }), nginx)).toBe("198.51.100.2");
    // Every hop is one of ours: no client address to trust.
    expect(getClientIp(headers({ "x-forwarded-for": "10.0.0.5, 10.1.0.9" }), nginx)).toBeNull();
  });

  it("combines a hop count with proxy ranges", () => {
    // Two counted proxies in front (the outer one's entry is rightmost), then our 10.1/16 hop.
    const both = config({ TRUSTED_PROXIES: "2, 10.1.0.0/16" });
    expect(getClientIp(headers({ "x-forwarded-for": "203.0.113.7, 198.51.100.2, 10.1.0.3, 192.0.2.50" }), both)).toBe("198.51.100.2");
    // Fewer entries than counted proxies: someone reached the app directly.
    expect(getClientIp(headers({ "x-forwarded-for": "198.51.100.2" }), both)).toBeNull();
  });

  it("on Vercel, uses the address Vercel sets", () => {
    const vercel = config({ VERCEL: "1" });
    expect(clientIpSource(vercel)).toBe("vercel");
    expect(getClientIp(headers({ "x-vercel-forwarded-for": "198.51.100.2", "x-forwarded-for": "203.0.113.7" }), vercel)).toBe(
      "198.51.100.2",
    );
    expect(getClientIp(headers({ "x-forwarded-for": "203.0.113.7" }), vercel)).toBeNull();
  });

  it("uses CLIENT_IP_HEADER first when it's set", () => {
    const cf = config({ CLIENT_IP_HEADER: "CF-Connecting-IP", VERCEL: "1" });
    expect(clientIpSource(cf)).toBe("header");
    expect(getClientIp(headers({ "cf-connecting-ip": "198.51.100.2", "x-vercel-forwarded-for": "192.0.2.1" }), cf)).toBe("198.51.100.2");
    // A chain in a single-value header isn't trusted without TRUSTED_PROXIES.
    expect(getClientIp(headers({ "cf-connecting-ip": "203.0.113.7, 198.51.100.2" }), cf)).toBeNull();
  });

  it("handles IPv6, and refuses anything that isn't an address", () => {
    const aca = config({ TRUSTED_PROXIES: "1" });
    expect(getClientIp(headers({ "x-forwarded-for": "2001:db8::7" }), aca)).toBe("2001:db8::7");
    expect(getClientIp(headers({ "x-forwarded-for": "198.51.100.2:4431" }), aca)).toBeNull();
    expect(getClientIp(headers({ "x-forwarded-for": "unknown" }), aca)).toBeNull();
    expect(getClientIp(headers({ "x-forwarded-for": "203.0.113.7, , 198.51.100.2" }), aca)).toBeNull();
    const v6proxies = config({ TRUSTED_PROXIES: "2001:db8:ffff::/48" });
    expect(getClientIp(headers({ "x-forwarded-for": "2001:db8::7, 2001:db8:ffff::1" }), v6proxies)).toBe("2001:db8::7");
  });

  it("reports TRUSTED_PROXIES entries it can't read instead of guessing", () => {
    const bad = config({ TRUSTED_PROXIES: "1, nginx, 10.0.0.0/99" });
    expect(bad.invalid).toEqual(["nginx", "10.0.0.0/99"]);
    expect(bad.proxyHops).toBe(1);
  });
});
