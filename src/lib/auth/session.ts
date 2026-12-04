import crypto from "crypto";
import type { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/env";
import type { UserRole } from "@/lib/auth/types";

export const SESSION_COOKIE_NAME = "tu_attendance_session";
const SESSION_TTL_SECONDS = 60 * 60 * 8; // 8 hours

export interface SessionClaims {
  sub: string;
  matricOrStaffNo: string;
  role: UserRole;
  name: string;
  email: string;
  iat: number;
  exp: number;
  jti: string;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

function signPayload(encodedPayload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(encodedPayload).digest("base64url");
}

export function createSessionToken(
  user: {
    id: string;
    matricOrStaffNo: string;
    role: UserRole;
    name: string;
    email: string;
  },
  secret: string = getEnv().SESSION_SECRET,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const claims: SessionClaims = {
    sub: user.id,
    matricOrStaffNo: user.matricOrStaffNo,
    role: user.role,
    name: user.name,
    email: user.email,
    iat: nowSeconds,
    exp: nowSeconds + SESSION_TTL_SECONDS,
    jti: crypto.randomUUID(),
  };

  const encoded = base64UrlEncode(JSON.stringify(claims));
  const sig = signPayload(encoded, secret);
  return `${encoded}.${sig}`;
}

export function verifySessionToken(
  token: string,
  secret: string = getEnv().SESSION_SECRET,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SessionClaims | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  if (!encoded || !signature) return null;

  const expected = signPayload(encoded, secret);
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecode(encoded)) as SessionClaims;
    if (!parsed.sub || !parsed.role || !parsed.exp || parsed.exp <= nowSeconds) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function attachSessionCookie(res: NextResponse, token: string): void {
  const env = getEnv();
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.COOKIE_SECURE || env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(res: NextResponse): void {
  const env = getEnv();
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: env.COOKIE_SECURE || env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export function readSessionFromRequest(req: NextRequest): SessionClaims | null {
  const raw = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!raw) return null;
  return verifySessionToken(raw);
}
