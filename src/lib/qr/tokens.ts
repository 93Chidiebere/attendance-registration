import crypto from "crypto";

/**
 * Opaque non-URL QR payload prefix (ADR-004: prevents copy-pasteable WhatsApp/email URLs).
 * Format: TU1.<base64url(session_id|time_bucket|nonce)>.<HMAC_SHA256_base64url>
 */
export const QR_TOKEN_PREFIX = "TU1";

export interface IssuedQrToken {
  payload: string;
  sessionId: string;
  bucket: number;
  nonce: string;
  ttlSeconds: number;
  issuedAtSec: number;
  bucketExpiresAtSec: number;
  remainingSeconds: number;
}

export type VerifyQrTokenResult =
  | {
      valid: true;
      sessionId: string;
      bucket: number;
      nonce: string;
      bucketAge: 0 | 1; // 0 = current bucket, 1 = previous bucket
    }
  | {
      valid: false;
      code: "TOKEN_EXPIRED" | "TOKEN_INVALID";
      reason: string;
    };

export function computeTimeBucket(serverTimeSec: number, ttlSeconds: number): number {
  if (ttlSeconds <= 0) {
    throw new Error("TOKEN_TTL_SECONDS must be positive");
  }
  return Math.floor(serverTimeSec / ttlSeconds);
}

function hmacSign(message: string, sessionSecret: string): string {
  return crypto.createHmac("sha256", sessionSecret).update(message).digest("base64url");
}

/**
 * Issue an opaque, signed rotating QR token using server time only.
 * The sessionSecret MUST stay server-side and never leave the server.
 */
export function issueQrToken(params: {
  sessionId: string;
  sessionSecret: string;
  ttlSeconds: number;
  nowMs?: number;
  nonce?: string;
}): IssuedQrToken {
  const nowMs = params.nowMs ?? Date.now();
  const serverTimeSec = Math.floor(nowMs / 1000);
  const bucket = computeTimeBucket(serverTimeSec, params.ttlSeconds);
  const nonce = params.nonce ?? crypto.randomBytes(8).toString("base64url");

  const rawBody = `${params.sessionId}|${bucket}|${nonce}`;
  const encodedBody = Buffer.from(rawBody, "utf8").toString("base64url");
  const sig = hmacSign(rawBody, params.sessionSecret);
  const payload = `${QR_TOKEN_PREFIX}.${encodedBody}.${sig}`;

  const bucketExpiresAtSec = (bucket + 1) * params.ttlSeconds;
  const remainingSeconds = Math.max(1, bucketExpiresAtSec - serverTimeSec);

  return {
    payload,
    sessionId: params.sessionId,
    bucket,
    nonce,
    ttlSeconds: params.ttlSeconds,
    issuedAtSec: serverTimeSec,
    bucketExpiresAtSec,
    remainingSeconds,
  };
}

/**
 * Parse the session ID out of an opaque token payload WITHOUT trusting it yet
 * (used to look up the session_secret from the DB before cryptographic verification).
 */
export function extractSessionIdFromQrToken(payload: string): string | null {
  const trimmed = payload.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== QR_TOKEN_PREFIX) return null;
  const encodedBody = parts[1];
  if (!encodedBody) return null;

  try {
    const decoded = Buffer.from(encodedBody, "base64url").toString("utf8");
    const fields = decoded.split("|");
    if (fields.length !== 3) return null;
    const sessionId = fields[0];
    return sessionId && sessionId.length > 0 ? sessionId : null;
  } catch {
    return null;
  }
}

/**
 * Verify an opaque QR token against the server-held session_secret and authoritative server clock.
 * Accepts ONLY the current time bucket and immediately previous time bucket (Section 8).
 */
export function verifyQrToken(params: {
  payload: string;
  expectedSessionId: string;
  sessionSecret: string;
  ttlSeconds: number;
  nowMs?: number;
}): VerifyQrTokenResult {
  const trimmed = params.payload.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== QR_TOKEN_PREFIX) {
    return { valid: false, code: "TOKEN_INVALID", reason: "Malformed QR token format." };
  }

  const [, encodedBody, providedSig] = parts;
  if (!encodedBody || !providedSig) {
    return { valid: false, code: "TOKEN_INVALID", reason: "Incomplete QR token." };
  }

  let rawBody: string;
  try {
    rawBody = Buffer.from(encodedBody, "base64url").toString("utf8");
  } catch {
    return { valid: false, code: "TOKEN_INVALID", reason: "Unreadable QR token payload." };
  }

  // Constant-time HMAC verification BEFORE trusting any fields
  const expectedSig = hmacSign(rawBody, params.sessionSecret);
  const sigBuf = Buffer.from(providedSig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, code: "TOKEN_INVALID", reason: "QR token signature verification failed." };
  }

  const fields = rawBody.split("|");
  if (fields.length !== 3) {
    return { valid: false, code: "TOKEN_INVALID", reason: "Corrupted QR token claims." };
  }

  const [sessionId, bucketStr, nonce] = fields;
  if (!sessionId || !bucketStr || !nonce) {
    return { valid: false, code: "TOKEN_INVALID", reason: "Missing QR token claims." };
  }

  if (sessionId !== params.expectedSessionId) {
    return { valid: false, code: "TOKEN_INVALID", reason: "QR token does not match this class session." };
  }

  const bucket = Number(bucketStr);
  if (!Number.isInteger(bucket) || bucket < 0) {
    return { valid: false, code: "TOKEN_INVALID", reason: "Invalid QR time bucket." };
  }

  const nowMs = params.nowMs ?? Date.now();
  const currentBucket = computeTimeBucket(Math.floor(nowMs / 1000), params.ttlSeconds);
  const bucketDiff = currentBucket - bucket;

  if (bucketDiff > 1) {
    return {
      valid: false,
      code: "TOKEN_EXPIRED",
      reason: "This QR code has expired. Please scan the live code currently displayed in class.",
    };
  }

  if (bucketDiff < 0) {
    return {
      valid: false,
      code: "TOKEN_INVALID",
      reason: "QR token timestamp is invalid.",
    };
  }

  return {
    valid: true,
    sessionId,
    bucket,
    nonce,
    bucketAge: bucketDiff as 0 | 1,
  };
}
