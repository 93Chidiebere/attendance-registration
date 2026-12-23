import { describe, it, expect, beforeEach } from "vitest";
import {
  checkRateLimit,
  enforceDeviceAndIpRateLimit,
  resetRateLimiters,
} from "@/lib/security/rate-limit";
import {
  computeLatencyStats,
  getProcessObservabilitySnapshot,
  recordRateLimitHit,
  recordScanSubmitMetric,
  recordScanValidateMetric,
  resetObservabilityMetrics,
} from "@/lib/observability/metrics";

describe("Phase 9 Unit Tests: Sliding-Window Rate Limiter & Observability Metrics", () => {
  beforeEach(() => {
    resetRateLimiters();
    resetObservabilityMetrics();
  });

  it("allows requests up to limit, blocks at limit+1 with Retry-After, and resets after window", async () => {
    const t0 = 1_700_000_000_000;

    for (let i = 1; i <= 5; i += 1) {
      const res = await checkRateLimit({
        key: "unit:device:abc",
        limit: 5,
        windowMs: 60_000,
        nowMs: t0 + i * 100,
      });
      expect(res.allowed).toBe(true);
      expect(res.remaining).toBe(5 - i);
    }

    // 6th request inside the 60s window must be blocked
    const blocked = await checkRateLimit({
      key: "unit:device:abc",
      limit: 5,
      windowMs: 60_000,
      nowMs: t0 + 1000,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(58);

    // Distinct key is unaffected
    const otherKey = await checkRateLimit({
      key: "unit:device:xyz",
      limit: 5,
      windowMs: 60_000,
      nowMs: t0 + 1000,
    });
    expect(otherKey.allowed).toBe(true);

    // After sliding window expires (t0 + 60_200), requests are allowed again
    const afterWindow = await checkRateLimit({
      key: "unit:device:abc",
      limit: 5,
      windowMs: 60_000,
      nowMs: t0 + 60_200,
    });
    expect(afterWindow.allowed).toBe(true);
  });

  it("enforces strict per-device limit while remaining campus-NAT-safe for peers on same IP", async () => {
    const sharedCampusNatIp = "10.20.1.100";

    // Device 1 exhausts its per-device limit of 3
    for (let i = 0; i < 3; i += 1) {
      const res = await enforceDeviceAndIpRateLimit({
        endpoint: "scan_validate",
        rawDeviceId: "device-abusive-0001",
        ip: sharedCampusNatIp,
        perDeviceLimit: 3,
      });
      expect(res.allowed).toBe(true);
    }

    const blocked = await enforceDeviceAndIpRateLimit({
      endpoint: "scan_validate",
      rawDeviceId: "device-abusive-0001",
      ip: sharedCampusNatIp,
      perDeviceLimit: 3,
    });
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.scope).toBe("device");
      expect(blocked.result.retryAfterSec).toBeGreaterThanOrEqual(1);
    }

    // Peer student on a different device sharing the exact same campus NAT IP is NOT blocked
    const peer = await enforceDeviceAndIpRateLimit({
      endpoint: "scan_validate",
      rawDeviceId: "device-peer-student-0002",
      ip: sharedCampusNatIp,
      perDeviceLimit: 3,
    });
    expect(peer.allowed).toBe(true);
  });

  it("computes accurate latency percentiles (p50, p95, max) and triggers error-spike alert", () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100 ms
    const stats = computeLatencyStats(samples);
    expect(stats.count).toBe(100);
    expect(stats.p50Ms).toBe(50);
    expect(stats.p95Ms).toBe(95);
    expect(stats.maxMs).toBe(100);

    // Record 9 clean validates + 3 server errors (25% error rate over 12 outcomes >= 10% threshold)
    for (let i = 0; i < 9; i += 1) {
      recordScanValidateMetric({ durationMs: 20 + i, ok: true });
    }
    recordScanSubmitMetric({ durationMs: 45, ok: true, idempotent: true });
    recordRateLimitHit("scan_validate");

    let snap = getProcessObservabilitySnapshot();
    expect(snap.errorAlert.alertActive).toBe(false);
    expect(snap.counters.validateOk).toBe(9);
    expect(snap.counters.submitIdempotent).toBe(1);
    expect(snap.counters.rateLimitBlocked).toBe(1);

    for (let i = 0; i < 3; i += 1) {
      recordScanSubmitMetric({
        durationMs: 120,
        ok: false,
        reason: "INTERNAL_ERROR",
        serverError: true,
      });
    }

    snap = getProcessObservabilitySnapshot();
    expect(snap.counters.serverErrors).toBe(3);
    expect(snap.errorAlert.alertActive).toBe(true);
    expect(snap.errorAlert.errorRatePct).toBeGreaterThanOrEqual(20);
    expect(snap.rejectionReasons["INTERNAL_ERROR"]).toBe(3);
  });
});
