export type ProximityConfidence = "high" | "medium" | "low";

export type ClientLocationStatus = "granted" | "denied" | "unavailable";

export interface ClientProximityPayload {
  locationStatus: ClientLocationStatus;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
}

export interface VenueProximityTarget {
  id: string;
  name: string;
  lat: number | null;
  lng: number | null;
  toleranceM: number;
  networkCidrs: string[];
  proximityPolicy: {
    mode?: "standard" | "strict_network" | "campus_geofence";
    requireNetworkForHigh?: boolean;
    [key: string]: unknown;
  };
}

export interface ProximityContext {
  requestIp: string;
  venue: VenueProximityTarget;
  client: ClientProximityPayload;
  tokenFresh: boolean;
  gpsMaxAcceptedAccuracyM: number;
  campusMaxDistanceM: number;
}

/**
 * Specification Section 7.3: Structured verifier result.
 */
export interface ProximitySignalResult {
  signal: string;
  passed: boolean;
  confidence: ProximityConfidence;
  details: Record<string, unknown>;
}

/**
 * Specification Section 7.3: Extensible ProximityVerifier interface so BLE beacon,
 * NFC, and Wi-Fi BSSID verifiers (native-app only) can plug in later without
 * modifying the attendance service.
 */
export interface ProximityVerifier {
  readonly signalName: string;
  verify(context: ProximityContext): Promise<ProximitySignalResult> | ProximitySignalResult;
}

export interface ProximityPolicyOutcome {
  confidence: ProximityConfidence | "unchecked";
  action: "accept" | "pending_review" | "reject";
  networkMatched: boolean;
  distanceToVenueM: number | null;
  flags: string[];
  reason: string;
  signals: ProximitySignalResult[];
}
