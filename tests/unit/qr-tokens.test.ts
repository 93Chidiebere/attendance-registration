import crypto from "crypto";
import { describe, it, expect } from "vitest";
import {
  computeTimeBucket,
  extractSessionIdFromQrToken,
  issueQrToken,
  QR_TOKEN_PREFIX,
  verifyQrToken,
} from "@/lib/qr/tokens";

describe("Rotating QR token protocol (Section 8 & ADR-004)", () => {
  const sessionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const secret = crypto.randomBytes(32).toString("hex");
  const ttl = 15;

  it("issues opaque non-URL tokens and extracts sessionId cleanly", () => {
    const issued = issueQrToken({
      sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs: 1_750_000_005_000,
    });

    expect(issued.payload.startsWith(`${QR_TOKEN_PREFIX}.`)).toBe(true);
    expect(issued.payload).not.toContain("http://");
    expect(issued.payload).not.toContain("https://");
    expect(extractSessionIdFromQrToken(issued.payload)).toBe(sessionId);
  });

  it("handles exact time-bucket edges (current & previous accepted; 2+ buckets rejected)", () => {
    // Bucket 0 covers [0..14], Bucket 1 covers [15..29], Bucket 2 starts at t=30
    const baseSec = 1_750_000_000 - (1_750_000_000 % ttl); // exact start of a bucket
    const issuedAtEdge = issueQrToken({
      sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs: (baseSec + ttl - 1) * 1000, // t = base + 14s (last second of bucket B)
    });

    expect(issuedAtEdge.bucket).toBe(computeTimeBucket(baseSec, ttl));
    expect(issuedAtEdge.remainingSeconds).toBe(1);

    // Same second (t = base + 14s): valid, current bucket
    const atSame = verifyQrToken({
      payload: issuedAtEdge.payload,
      expectedSessionId: sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs: (baseSec + ttl - 1) * 1000,
    });
    expect(atSame.valid).toBe(true);
    if (atSame.valid) expect(atSame.bucketAge).toBe(0);

    // Exact rollover (t = base + 15s): valid, previous bucket (bucketAge = 1)
    const atRollover = verifyQrToken({
      payload: issuedAtEdge.payload,
      expectedSessionId: sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs: (baseSec + ttl) * 1000,
    });
    expect(atRollover.valid).toBe(true);
    if (atRollover.valid) expect(atRollover.bucketAge).toBe(1);

    // Last second of previous-bucket grace (t = base + 29s): still valid
    const atGraceEnd = verifyQrToken({
      payload: issuedAtEdge.payload,
      expectedSessionId: sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs: (baseSec + 2 * ttl - 1) * 1000,
    });
    expect(atGraceEnd.valid).toBe(true);

    // Exact expiry boundary (t = base + 30s): MUST reject as TOKEN_EXPIRED
    const atExpired = verifyQrToken({
      payload: issuedAtEdge.payload,
      expectedSessionId: sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs: (baseSec + 2 * ttl) * 1000,
    });
    expect(atExpired.valid).toBe(false);
    if (!atExpired.valid) expect(atExpired.code).toBe("TOKEN_EXPIRED");

    // Future bucket (clock skew / forged future bucket): MUST reject as TOKEN_INVALID
    const futureCheck = verifyQrToken({
      payload: issuedAtEdge.payload,
      expectedSessionId: sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs: (baseSec - 1) * 1000,
    });
    expect(futureCheck.valid).toBe(false);
    if (!futureCheck.valid) expect(futureCheck.code).toBe("TOKEN_INVALID");
  });

  it("rejects tampered payloads, altered signatures, wrong secret, and wrong sessionId", () => {
    const nowMs = 1_750_000_005_000;
    const issued = issueQrToken({
      sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs,
    });
    const parts = issued.payload.split(".");

    // 1. Tampered payload body
    const tamperedBody = `${parts[0]}.${parts[1]}A.${parts[2]}`;
    const r1 = verifyQrToken({
      payload: tamperedBody,
      expectedSessionId: sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs,
    });
    expect(r1.valid).toBe(false);
    if (!r1.valid) expect(r1.code).toBe("TOKEN_INVALID");

    // 2. Tampered signature
    const flippedSig =
      parts[2]!.slice(0, -1) + (parts[2]!.endsWith("A") ? "B" : "A");
    const r2 = verifyQrToken({
      payload: `${parts[0]}.${parts[1]}.${flippedSig}`,
      expectedSessionId: sessionId,
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs,
    });
    expect(r2.valid).toBe(false);

    // 3. Forged with wrong session secret
    const r3 = verifyQrToken({
      payload: issued.payload,
      expectedSessionId: sessionId,
      sessionSecret: crypto.randomBytes(32).toString("hex"),
      ttlSeconds: ttl,
      nowMs,
    });
    expect(r3.valid).toBe(false);

    // 4. Token replayed against a different session ID
    const r4 = verifyQrToken({
      payload: issued.payload,
      expectedSessionId: "11111111-2222-4333-8444-555555555555",
      sessionSecret: secret,
      ttlSeconds: ttl,
      nowMs,
    });
    expect(r4.valid).toBe(false);
  });
});
