import type {
  ProximityContext,
  ProximitySignalResult,
  ProximityVerifier,
} from "@/lib/proximity/types";

/**
 * Normalize IPv4-mapped IPv6 addresses like "::ffff:10.20.1.5" -> "10.20.1.5".
 */
export function normalizeIpv4(rawIp: string): string | null {
  const trimmed = rawIp.trim();
  const v4 = trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
  const parts = v4.split(".");
  if (parts.length !== 4) return null;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
  }
  return v4;
}

function ipv4ToUint32(ipv4: string): number {
  const [a, b, c, d] = ipv4.split(".").map(Number);
  return (((a! << 24) | (b! << 16) | (c! << 8) | d!) >>> 0);
}

/**
 * Check whether an IPv4 address falls inside a CIDR block (e.g. "10.20.1.0/24")
 * or matches a bare IPv4 address (treated as /32).
 */
export function isIpInCidr(rawIp: string, cidr: string): boolean {
  const ip = normalizeIpv4(rawIp);
  if (!ip) return false;

  const [networkPart, prefixPart] = cidr.trim().split("/");
  if (!networkPart) return false;
  const netIp = normalizeIpv4(networkPart);
  if (!netIp) return false;

  const prefixLen = prefixPart === undefined ? 32 : Number(prefixPart);
  if (!Number.isInteger(prefixLen) || prefixLen < 0 || prefixLen > 32) return false;

  if (prefixLen === 0) return true;
  const mask = (~0 << (32 - prefixLen)) >>> 0;
  return (ipv4ToUint32(ip) & mask) === (ipv4ToUint32(netIp) & mask);
}

export class VenueNetworkVerifier implements ProximityVerifier {
  public readonly signalName = "venue_network";

  verify(context: ProximityContext): ProximitySignalResult {
    const cidrs = context.venue.networkCidrs ?? [];
    if (cidrs.length === 0) {
      return {
        signal: this.signalName,
        passed: false,
        confidence: "medium",
        details: { configured: false, matchedCidr: null },
      };
    }

    const matchedCidr = cidrs.find((cidr) => isIpInCidr(context.requestIp, cidr)) ?? null;
    return {
      signal: this.signalName,
      passed: matchedCidr !== null,
      confidence: matchedCidr !== null ? "high" : "low",
      details: { configured: true, matchedCidr },
    };
  }
}
