import type {
  ProximityContext,
  ProximitySignalResult,
  ProximityVerifier,
} from "@/lib/proximity/types";

const EARTH_RADIUS_M = 6_371_000;

/**
 * Haversine great-circle distance in metres between two WGS-84 coordinates.
 */
export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_M * c * 10) / 10;
}

export class CoarseGeolocationVerifier implements ProximityVerifier {
  public readonly signalName = "coarse_geolocation";

  verify(context: ProximityContext): ProximitySignalResult {
    const { venue, client, gpsMaxAcceptedAccuracyM, campusMaxDistanceM } = context;

    if (client.locationStatus === "denied") {
      return {
        signal: this.signalName,
        passed: false,
        confidence: "medium",
        details: { status: "denied", distanceM: null, accuracyM: null },
      };
    }

    if (
      client.locationStatus === "unavailable" ||
      client.lat === undefined ||
      client.lat === null ||
      client.lng === undefined ||
      client.lng === null
    ) {
      return {
        signal: this.signalName,
        passed: false,
        confidence: "medium",
        details: { status: "unavailable", distanceM: null, accuracyM: null },
      };
    }

    if (venue.lat === null || venue.lng === null) {
      return {
        signal: this.signalName,
        passed: false,
        confidence: "medium",
        details: { status: "venue_unmapped", distanceM: null, accuracyM: client.accuracyM ?? null },
      };
    }

    const distanceM = haversineDistanceMeters(client.lat, client.lng, venue.lat, venue.lng);
    const accuracyM = client.accuracyM ?? null;
    const accuracyAcceptable = accuracyM !== null && accuracyM <= gpsMaxAcceptedAccuracyM;

    // Clearly far from campus (even allowing for reasonable GPS error margin)
    const conservativeDistance =
      accuracyM !== null ? Math.max(0, distanceM - Math.min(accuracyM, 200)) : distanceM;
    if (conservativeDistance > campusMaxDistanceM) {
      return {
        signal: this.signalName,
        passed: false,
        confidence: "low",
        details: {
          status: "far_from_campus",
          distanceM,
          accuracyM,
          campusMaxDistanceM,
        },
      };
    }

    // Within venue tolerance with acceptable reported accuracy
    if (distanceM <= venue.toleranceM && accuracyAcceptable) {
      return {
        signal: this.signalName,
        passed: true,
        confidence: "high",
        details: {
          status: "within_tolerance",
          distanceM,
          accuracyM,
          toleranceM: venue.toleranceM,
        },
      };
    }

    // On campus / roughly consistent, or poor GPS accuracy
    return {
      signal: this.signalName,
      passed: false,
      confidence: "medium",
      details: {
        status: !accuracyAcceptable ? "low_accuracy" : "outside_venue_tolerance_on_campus",
        distanceM,
        accuracyM,
        toleranceM: venue.toleranceM,
        gpsMaxAcceptedAccuracyM,
      },
    };
  }
}
