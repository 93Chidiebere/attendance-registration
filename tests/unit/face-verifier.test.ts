import { describe, it, expect } from "vitest";
import { decryptEmbedding, encryptEmbedding } from "@/lib/face/crypto";
import { LocalHeuristicFaceVerifier } from "@/lib/face/local-verifier";
import type { FaceCaptureFrame } from "@/lib/face/types";

function makeLiveFrames(
  subjectId: string,
  challenge: "blink" | "turn_left" | "turn_right",
): FaceCaptureFrame[] {
  const base = 1_760_000_000_000;
  const encode = (tag: string) =>
    Buffer.from(`LIVE_SUBJECT:${subjectId}|${tag}`, "utf8").toString("base64");

  if (challenge === "blink") {
    return [
      { dataBase64: encode("frame-1-eyes-open-aaa"), capturedAtMs: base, clientMetrics: { eyeAspectRatio: 0.32, brightness: 0.5, moireScore: 0.1 } },
      { dataBase64: encode("frame-2-eyes-closed-bbbbbb"), capturedAtMs: base + 450, clientMetrics: { eyeAspectRatio: 0.14, brightness: 0.51, moireScore: 0.1 } },
      { dataBase64: encode("frame-3-eyes-open-ccccccccc"), capturedAtMs: base + 900, clientMetrics: { eyeAspectRatio: 0.31, brightness: 0.49, moireScore: 0.1 } },
    ];
  }
  if (challenge === "turn_left") {
    return [
      { dataBase64: encode("frame-1-center-aaa"), capturedAtMs: base, clientMetrics: { yawDeg: 0, brightness: 0.5, moireScore: 0.1 } },
      { dataBase64: encode("frame-2-left-bbbbbb"), capturedAtMs: base + 450, clientMetrics: { yawDeg: -18, brightness: 0.5, moireScore: 0.1 } },
      { dataBase64: encode("frame-3-center-ccccccccc"), capturedAtMs: base + 900, clientMetrics: { yawDeg: -2, brightness: 0.5, moireScore: 0.1 } },
    ];
  }
  return [
    { dataBase64: encode("frame-1-center-aaa"), capturedAtMs: base, clientMetrics: { yawDeg: 0, brightness: 0.5, moireScore: 0.1 } },
    { dataBase64: encode("frame-2-right-bbbbbb"), capturedAtMs: base + 450, clientMetrics: { yawDeg: 20, brightness: 0.5, moireScore: 0.1 } },
    { dataBase64: encode("frame-3-center-ccccccccc"), capturedAtMs: base + 900, clientMetrics: { yawDeg: 1, brightness: 0.5, moireScore: 0.1 } },
  ];
}

describe("biometric embedding encryption at rest (AES-256-GCM)", () => {
  it("encrypts, decrypts, and rejects tampered ciphertexts", () => {
    const key = "unit-test-biometric-key-with-at-least-32-chars-999";
    const original = [0.125, -0.45, 0.88, 0.01];
    const enc = encryptEmbedding(original, key);

    expect(enc.startsWith("v1.")).toBe(true);
    expect(enc).not.toContain("0.125");
    expect(decryptEmbedding(enc, key)).toEqual(original);

    const tampered = enc.slice(0, -1) + (enc.endsWith("A") ? "B" : "A");
    expect(() => decryptEmbedding(tampered, key)).toThrow();
  });
});

describe("LocalHeuristicFaceVerifier liveness anti-replay & cosine matching", () => {
  const verifier = new LocalHeuristicFaceVerifier();

  it("blocks static photo attacks, screen replays, and challenge mismatches", async () => {
    const base = 1_760_000_000_000;
    const staticPayload = Buffer.from("LIVE_SUBJECT:stu-1|identical-photo", "utf8").toString("base64");

    // 1. Static photo (identical frames)
    const staticRes = await verifier.liveness(
      [
        { dataBase64: staticPayload, capturedAtMs: base },
        { dataBase64: staticPayload, capturedAtMs: base + 450 },
        { dataBase64: staticPayload, capturedAtMs: base + 900 },
      ],
      "blink",
    );
    expect(staticRes.passed).toBe(false);
    expect(staticRes.attackType).toBe("static_photo");

    // 2. Screen replay (high moire glare score)
    const screenFrames = makeLiveFrames("stu-1", "blink").map((f) => ({
      ...f,
      clientMetrics: { ...f.clientMetrics, moireScore: 0.85 },
    }));
    const screenRes = await verifier.liveness(screenFrames, "blink");
    expect(screenRes.passed).toBe(false);
    expect(screenRes.attackType).toBe("screen_replay");

    // 3. Abrupt burst replay (< 350ms span)
    const burstFrames = makeLiveFrames("stu-1", "blink").map((f, i) => ({
      ...f,
      capturedAtMs: base + i * 50,
    }));
    const burstRes = await verifier.liveness(burstFrames, "blink");
    expect(burstRes.passed).toBe(false);
    expect(burstRes.attackType).toBe("screen_replay");

    // 4. Challenge mismatch (prompt was turn_left, student blinked instead with yaw 0)
    const wrongChallenge = await verifier.liveness(makeLiveFrames("stu-1", "turn_right"), "turn_left");
    expect(wrongChallenge.passed).toBe(false);
    expect(wrongChallenge.attackType).toBe("challenge_mismatch");
  });

  it("passes genuine live captures and separates genuine vs impostor embeddings", async () => {
    const liveA = makeLiveFrames("tu-portal-stu-001", "blink");
    const liveRes = await verifier.liveness(liveA, "blink");
    expect(liveRes.passed).toBe(true);

    const enrolled = await verifier.enrol(liveA);
    const genuine = await verifier.verify(
      enrolled.embedding,
      makeLiveFrames("tu-portal-stu-001", "turn_left"),
    );
    expect(genuine.score).toBeGreaterThan(0.95);

    const impostor = await verifier.verify(
      enrolled.embedding,
      makeLiveFrames("tu-portal-stu-999", "turn_left"),
    );
    expect(impostor.score).toBeLessThan(0.65);

    const portalMatch = await verifier.compareWithPortalPhoto(
      enrolled.embedding,
      "https://portal.trinityuniversity.edu.ng/photos/tu-portal-stu-001.jpg",
    );
    expect(portalMatch.compared).toBe(true);
    expect(portalMatch.score).toBeGreaterThan(0.95);
  });
});
