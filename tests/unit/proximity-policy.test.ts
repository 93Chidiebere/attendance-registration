import { describe, it, expect } from "vitest";
import { isIpInCidr } from "@/lib/proximity/network";
import { haversineDistanceMeters } from "@/lib/proximity/geo";
import {
  DEFAULT_PROXIMITY_VERIFIERS,
  runProximityVerification,
} from "@/lib/proximity/policy";
import type {
  ProximityContext,
  ProximityVerifier,
  VenueProximityTarget,
} from "@/lib/proximity/types";

const TRINITY_ROOM: VenueProximityTarget = {
  id: "venue-1",
  name: "Science Block Room 201",
  lat: 6.5097,
  lng: 3.3712,
  toleranceM: 50,
  networkCidrs: ["10.20.3.0/24"],
  proximityPolicy: { mode: "standard", requireNetworkForHigh: false },
};

function makeCtx(overrides?: Partial<ProximityContext>): ProximityContext {
  return {
    requestIp: "197.210.50.10", // off campus Wi-Fi by default
    venue: TRINITY_ROOM,
    client: { locationStatus: "unavailable" },
    tokenFresh: true,
    gpsMaxAcceptedAccuracyM: 100,
    campusMaxDistanceM: 500,
    ...overrides,
  };
}

describe("venue network CIDR matching", () => {
  it("matches IPv4 and IPv4-mapped IPv6 addresses inside CIDR ranges", () => {
    expect(isIpInCidr("10.20.3.45", "10.20.3.0/24")).toBe(true);
    expect(isIpInCidr("::ffff:10.20.3.45", "10.20.3.0/24")).toBe(true);
    expect(isIpInCidr("10.20.4.1", "10.20.3.0/24")).toBe(false);
    expect(isIpInCidr("192.168.1.5", "192.168.1.5")).toBe(true);
    expect(isIpInCidr("not-an-ip", "10.20.3.0/24")).toBe(false);
  });
});

describe("Haversine distance calculation", () => {
  it("computes accurate distances in metres", () => {
    expect(haversineDistanceMeters(6.5097, 3.3712, 6.5097, 3.3712)).toBe(0);
    // ~10 km north (Ikeja vs Yaba)
    const dist = haversineDistanceMeters(6.6018, 3.3515, 6.5097, 3.3712);
    expect(dist).toBeGreaterThan(9_000);
    expect(dist).toBeLessThan(12_000);
  });
});

describe("Section 7.2 proximity confidence policy (all signal combinations)", () => {
  it("returns HIGH -> accept when venue network matches", async () => {
    const res = await runProximityVerification(
      makeCtx({ requestIp: "10.20.3.88", client: { locationStatus: "unavailable" } }),
    );
    expect(res.confidence).toBe("high");
    expect(res.action).toBe("accept");
    expect(res.networkMatched).toBe(true);
  });

  it("returns HIGH -> accept when GPS is within venue tolerance with acceptable accuracy", async () => {
    const res = await runProximityVerification(
      makeCtx({
        client: { locationStatus: "granted", lat: 6.5098, lng: 3.3712, accuracyM: 25 },
      }),
    );
    expect(res.confidence).toBe("high");
    expect(res.action).toBe("accept");
    expect(res.distanceToVenueM).toBeLessThan(50);
  });

  it("downgrades to MEDIUM -> pending_review when venue enforces strict_network without Wi-Fi match", async () => {
    const strictVenue: VenueProximityTarget = {
      ...TRINITY_ROOM,
      proximityPolicy: { mode: "strict_network", requireNetworkForHigh: true },
    };
    const res = await runProximityVerification(
      makeCtx({
        venue: strictVenue,
        client: { locationStatus: "granted", lat: 6.5097, lng: 3.3712, accuracyM: 15 },
      }),
    );
    expect(res.confidence).toBe("medium");
    expect(res.action).toBe("pending_review");
    expect(res.flags).toContain("venue_network_required");
  });

  it("returns MEDIUM -> pending_review when GPS accuracy is poor or only roughly on campus", async () => {
    const poorAcc = await runProximityVerification(
      makeCtx({
        client: { locationStatus: "granted", lat: 6.5097, lng: 3.3712, accuracyM: 220 },
      }),
    );
    expect(poorAcc.confidence).toBe("medium");
    expect(poorAcc.action).toBe("pending_review");
    expect(poorAcc.flags).toContain("low_gps_accuracy");

    // ~150m away (on campus, outside 50m room tolerance)
    const coarse = await runProximityVerification(
      makeCtx({
        client: { locationStatus: "granted", lat: 6.511, lng: 3.3712, accuracyM: 25 },
      }),
    );
    expect(coarse.confidence).toBe("medium");
    expect(coarse.action).toBe("pending_review");
    expect(coarse.flags).toContain("coarse_location_only");
  });

  it("returns MEDIUM -> pending_review when location is unavailable off-Wi-Fi", async () => {
    const res = await runProximityVerification(makeCtx());
    expect(res.confidence).toBe("medium");
    expect(res.action).toBe("pending_review");
    expect(res.flags).toContain("location_unavailable");
  });

  it("implements Section 7.2 denied-location fallback precisely", async () => {
    // Denied + network matched -> medium (pending_review)
    const deniedOnWifi = await runProximityVerification(
      makeCtx({
        requestIp: "10.20.3.20",
        client: { locationStatus: "denied" },
        tokenFresh: false,
      }),
    );
    expect(deniedOnWifi.confidence).toBe("medium");
    expect(deniedOnWifi.action).toBe("pending_review");
    expect(deniedOnWifi.networkMatched).toBe(true);
    expect(deniedOnWifi.flags).toContain("location_denied");

    // Denied + off-Wi-Fi + fresh token -> medium (pending_review)
    const deniedFresh = await runProximityVerification(
      makeCtx({
        requestIp: "197.210.50.10",
        client: { locationStatus: "denied" },
        tokenFresh: true,
      }),
    );
    expect(deniedFresh.confidence).toBe("medium");
    expect(deniedFresh.action).toBe("pending_review");
    expect(deniedFresh.flags).toContain("location_denied");

    // Denied + off-Wi-Fi + stale token -> LOW (reject)
    const deniedStale = await runProximityVerification(
      makeCtx({
        requestIp: "197.210.50.10",
        client: { locationStatus: "denied" },
        tokenFresh: false,
      }),
    );
    expect(deniedStale.confidence).toBe("low");
    expect(deniedStale.action).toBe("reject");
  });

  it("returns LOW -> reject when clearly far from campus without venue network", async () => {
    const far = await runProximityVerification(
      makeCtx({
        client: { locationStatus: "granted", lat: 6.6018, lng: 3.3515, accuracyM: 30 },
      }),
    );
    expect(far.confidence).toBe("low");
    expect(far.action).toBe("reject");
    expect(far.flags).toContain("far_from_campus");
  });

  it("supports pluggable ProximityVerifier implementations (Section 7.3 BLE/NFC extensibility)", async () => {
    const mockBleVerifier: ProximityVerifier = {
      signalName: "ble_beacon",
      verify: () => ({
        signal: "ble_beacon",
        passed: true,
        confidence: "high",
        details: { beaconId: "TU-ROOM-201-BEACON", rssi: -58 },
      }),
    };

    const res = await runProximityVerification(
      makeCtx({ client: { locationStatus: "unavailable" } }),
      [...DEFAULT_PROXIMITY_VERIFIERS, mockBleVerifier],
    );
    expect(res.confidence).toBe("high");
    expect(res.action).toBe("accept");
    expect(res.signals.some((s) => s.signal === "ble_beacon" && s.passed)).toBe(true);
  });
});
