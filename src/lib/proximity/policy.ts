import { VenueNetworkVerifier } from "@/lib/proximity/network";
import { CoarseGeolocationVerifier } from "@/lib/proximity/geo";
import type {
  ProximityContext,
  ProximityPolicyOutcome,
  ProximitySignalResult,
  ProximityVerifier,
} from "@/lib/proximity/types";

export const DEFAULT_PROXIMITY_VERIFIERS: readonly ProximityVerifier[] = [
  new VenueNetworkVerifier(),
  new CoarseGeolocationVerifier(),
];

/**
 * Specification Section 7.2 Confidence Policy Evaluator:
 * - High -> accept: valid token AND (venue network matched OR coordinates within venue tolerance with acceptable accuracy)
 * - Medium -> Pending review: valid token, no network match and coarse location roughly consistent or unavailable
 * - Low -> reject: clearly far from campus, or denied location without network match or fresh token
 * - Denied location fallback: do not block outright; fall back to medium (Pending review) when network matches or token is fresh, and reject otherwise.
 */
export function evaluateProximityPolicy(
  context: ProximityContext,
  signals: ProximitySignalResult[],
): ProximityPolicyOutcome {
  const networkSignal = signals.find((s) => s.signal === "venue_network");
  const geoSignal = signals.find((s) => s.signal === "coarse_geolocation");
  // Any future native verifier (e.g. ble_beacon, nfc) achieving high pass can also satisfy high proximity
  const nativeHighPass = signals.some(
    (s) =>
      s.signal !== "venue_network" &&
      s.signal !== "coarse_geolocation" &&
      s.passed &&
      s.confidence === "high",
  );

  const networkMatched = Boolean(networkSignal?.passed);
  const geoStatus = String(geoSignal?.details.status ?? "unavailable");
  const distanceToVenueM =
    typeof geoSignal?.details.distanceM === "number" ? geoSignal.details.distanceM : null;

  const requireNetworkForHigh =
    Boolean(context.venue.proximityPolicy?.requireNetworkForHigh) ||
    context.venue.proximityPolicy?.mode === "strict_network";

  const flags: string[] = [];
  if (!networkMatched) flags.push("no_network_match");

  // 1. Explicit Section 7.2 denied-location fallback rule
  if (context.client.locationStatus === "denied") {
    flags.push("location_denied");
    if (networkMatched || context.tokenFresh || nativeHighPass) {
      return {
        confidence: "medium",
        action: "pending_review",
        networkMatched,
        distanceToVenueM: null,
        flags,
        reason: networkMatched
          ? "Location permission was denied, but you are on the venue network. Recorded as Pending review."
          : "Location permission was denied. Because your live QR scan was fresh, your check-in was recorded as Pending review.",
        signals,
      };
    }

    return {
      confidence: "low",
      action: "reject",
      networkMatched: false,
      distanceToVenueM: null,
      flags,
      reason:
        "Location permission was denied and neither venue Wi-Fi nor a fresh live QR token could confirm your presence. Enable location or connect to campus Wi-Fi and scan again.",
      signals,
    };
  }

  // 2. Clearly far from campus (when not on venue network and no native proximity pass)
  if (geoStatus === "far_from_campus" && !networkMatched && !nativeHighPass) {
    flags.push("far_from_campus");
    return {
      confidence: "low",
      action: "reject",
      networkMatched: false,
      distanceToVenueM,
      flags,
      reason: `Your device location (${distanceToVenueM !== null ? `${Math.round(distanceToVenueM)} m` : "far"} from ${context.venue.name}) is outside campus bounds. You must be physically present in class to mark attendance.`,
      signals,
    };
  }

  // 3. High confidence acceptance
  const geoWithinTolerance = Boolean(geoSignal?.passed && geoSignal.confidence === "high");
  if (networkMatched || nativeHighPass || (geoWithinTolerance && !requireNetworkForHigh)) {
    if (geoStatus === "far_from_campus") {
      flags.push("gps_mismatch_on_venue_wifi");
    }
    return {
      confidence: "high",
      action: "accept",
      networkMatched,
      distanceToVenueM,
      flags,
      reason: networkMatched
        ? "Verified via live QR and venue network."
        : nativeHighPass
          ? "Verified via live QR and close-range proximity sensor."
          : "Verified via live QR and campus venue coordinates.",
      signals,
    };
  }

  // 4. Medium confidence -> Pending review with specific flags
  if (geoStatus === "unavailable" || geoStatus === "venue_unmapped") {
    flags.push("location_unavailable");
  } else if (geoStatus === "low_accuracy") {
    flags.push("low_gps_accuracy");
  } else if (geoStatus === "outside_venue_tolerance_on_campus") {
    flags.push("coarse_location_only");
  }
  if (requireNetworkForHigh && !networkMatched) {
    flags.push("venue_network_required");
  }

  const reason =
    geoStatus === "unavailable"
      ? "Location signal was unavailable and you are not on the venue Wi-Fi. Recorded as Pending review for your lecturer/HOD."
      : geoStatus === "low_accuracy"
        ? "GPS accuracy was too coarse and you are not on venue Wi-Fi. Recorded as Pending review."
        : requireNetworkForHigh
          ? `This venue (${context.venue.name}) requires venue Wi-Fi for automatic approval. Recorded as Pending review.`
          : "Location was only roughly consistent with the venue without a venue Wi-Fi match. Recorded as Pending review.";

  return {
    confidence: "medium",
    action: "pending_review",
    networkMatched,
    distanceToVenueM,
    flags,
    reason,
    signals,
  };
}

export async function runProximityVerification(
  context: ProximityContext,
  verifiers: readonly ProximityVerifier[] = DEFAULT_PROXIMITY_VERIFIERS,
): Promise<ProximityPolicyOutcome> {
  const signals = await Promise.all(verifiers.map((v) => Promise.resolve(v.verify(context))));
  return evaluateProximityPolicy(context, signals);
}
