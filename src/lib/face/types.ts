export const LIVENESS_PROMPTS = ["blink", "turn_left", "turn_right"] as const;
export type LivenessPrompt = (typeof LIVENESS_PROMPTS)[number];

export interface FaceCaptureFrame {
  /** Compressed JPEG/PNG frame payload (base64 or data URL) */
  dataBase64: string;
  /** Monotonic client capture timestamp (ms) */
  capturedAtMs: number;
  width?: number;
  height?: number;
  /** Optional client-side face-landmark telemetry verified alongside server frame analysis */
  clientMetrics?: {
    eyeAspectRatio?: number;
    yawDeg?: number;
    lumaVariance?: number;
    moireScore?: number;
    brightness?: number;
  };
}

export interface LivenessCheckResult {
  passed: boolean;
  confidence: number; // 0..1
  attackType: "none" | "static_photo" | "screen_replay" | "challenge_mismatch" | "poor_quality";
  reason: string;
}

export interface EnrolResult {
  embedding: number[];
  modelVersion: string;
  qualityScore: number;
}

export interface VerifyResult {
  score: number; // cosine similarity normalized to 0..1
  modelVersion: string;
}

/**
 * Specification Section 9: Swappable FaceVerifier interface.
 * Default production deployment uses containerised ArcFace/InsightFace behind HttpFaceVerifier;
 * LocalHeuristicFaceVerifier provides deterministic anti-replay & cosine matching for local/CI.
 */
export interface FaceVerifier {
  readonly modelVersion: string;
  liveness(frames: FaceCaptureFrame[], challenge: LivenessPrompt): Promise<LivenessCheckResult>;
  enrol(frames: FaceCaptureFrame[]): Promise<EnrolResult>;
  verify(enrolledEmbedding: number[], frames: FaceCaptureFrame[]): Promise<VerifyResult>;
  compareWithPortalPhoto(
    enrolledEmbedding: number[],
    portalPhotoRef: string | null,
  ): Promise<{ score: number | null; compared: boolean }>;
}
