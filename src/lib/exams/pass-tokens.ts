import crypto from "crypto";
import { getEnv } from "@/lib/env";

const PASS_PREFIX = "TUP1";

export interface DecodedExamPassToken {
  studentId: string;
  passVersion: number;
}

function computeSignature(encodedBody: string, secret: string): string {
  // 16-byte truncated HMAC-SHA256 keeps the printed ID-card QR compact & fast to scan
  return crypto
    .createHmac("sha256", secret)
    .update(`exam-pass:${encodedBody}`)
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

/**
 * Create an opaque, tamper-evident, revocable QR pass token printed onto a student's ID card:
 *   TUP1.<base64url(studentId|passVersion)>.<hmac16>
 * Contains no cleartext PII if scanned outside the app; revocable by incrementing passVersion.
 */
export function signExamPassToken(
  params: { studentId: string; passVersion: number },
  secret: string = getEnv().SESSION_SECRET,
): string {
  const body = Buffer.from(`${params.studentId}|${params.passVersion}`, "utf8").toString(
    "base64url",
  );
  const sig = computeSignature(body, secret);
  return `${PASS_PREFIX}.${body}.${sig}`;
}

export function verifyExamPassToken(
  rawToken: string,
  secret: string = getEnv().SESSION_SECRET,
): { ok: true; data: DecodedExamPassToken } | { ok: false; reason: string } {
  const trimmed = rawToken.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== PASS_PREFIX) {
    return { ok: false, reason: "Not a valid Trinity Student Exam QR Pass." };
  }
  const [, body, sig] = parts;
  if (!body || !sig) {
    return { ok: false, reason: "Malformed Exam QR Pass." };
  }

  const expected = computeSignature(body, secret);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "Exam QR Pass signature could not be verified." };
  }

  let decoded: string;
  try {
    decoded = Buffer.from(body, "base64url").toString("utf8");
  } catch {
    return { ok: false, reason: "Exam QR Pass payload is corrupted." };
  }

  const [studentId, versionStr] = decoded.split("|");
  const passVersion = Number(versionStr);
  if (
    !studentId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(studentId) ||
    !Number.isInteger(passVersion) ||
    passVersion < 1
  ) {
    return { ok: false, reason: "Exam QR Pass payload is invalid." };
  }

  return { ok: true, data: { studentId, passVersion } };
}
