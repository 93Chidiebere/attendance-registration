import type { NextRequest } from "next/server";
import { getEnv } from "@/lib/env";

export function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "127.0.0.1";
}

function isInternalBindHost(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    lower.startsWith("0.0.0.0") ||
    lower.startsWith("127.0.0.1") ||
    lower.startsWith("[::]") ||
    lower.includes(".railway.internal")
  );
}

/**
 * Resolve the public browser-facing origin behind reverse proxies (Railway, Vercel, Nginx).
 * Never returns internal Docker bind hosts like http://0.0.0.0:8080.
 */
export function getPublicOrigin(req: NextRequest): string {
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  if (forwardedHost && !isInternalBindHost(forwardedHost)) {
    return `${forwardedProto}://${forwardedHost}`;
  }

  const host = req.headers.get("host")?.trim();
  if (host && !isInternalBindHost(host)) {
    const proto = req.nextUrl.protocol.replace(":", "") || "http";
    return `${proto}://${host}`;
  }

  const reqOrigin = req.nextUrl.origin;
  if (reqOrigin && !isInternalBindHost(req.nextUrl.host)) {
    return reqOrigin;
  }

  return getEnv().APP_URL;
}
