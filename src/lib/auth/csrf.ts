import crypto from "crypto";
import type { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/env";

export const CSRF_COOKIE_NAME = "tu_attendance_csrf";
export const CSRF_HEADER_NAME = "x-csrf-token";

export function generateCsrfToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function attachCsrfCookie(res: NextResponse, token: string): void {
  const env = getEnv();
  res.cookies.set(CSRF_COOKIE_NAME, token, {
    httpOnly: false, // Readable by same-origin client script for double-submit header
    sameSite: "lax",
    secure: env.COOKIE_SECURE || env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 8,
  });
}

export function clearCsrfCookie(res: NextResponse): void {
  const env = getEnv();
  res.cookies.set(CSRF_COOKIE_NAME, "", {
    httpOnly: false,
    sameSite: "lax",
    secure: env.COOKIE_SECURE || env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export function verifyCsrfPair(cookieToken: string | undefined, headerToken: string | undefined): boolean {
  if (!cookieToken || !headerToken) return false;
  const a = Buffer.from(cookieToken);
  const b = Buffer.from(headerToken);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyCsrfFromRequest(req: NextRequest): boolean {
  const cookieToken = req.cookies.get(CSRF_COOKIE_NAME)?.value;
  const headerToken = req.headers.get(CSRF_HEADER_NAME) ?? undefined;
  return verifyCsrfPair(cookieToken, headerToken);
}

/**
 * Prevent open redirects in SSO returnTo parameters.
 */
export function sanitizeReturnTo(raw: string | null | undefined): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/";
  }
  return trimmed;
}
