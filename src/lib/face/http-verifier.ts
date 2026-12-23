import type {
  EnrolResult,
  FaceCaptureFrame,
  FaceVerifier,
  LivenessCheckResult,
  LivenessPrompt,
  VerifyResult,
} from "@/lib/face/types";

/**
 * Production HTTP adapter calling the isolated containerised FaceVerifier service
 * (e.g. InsightFace / ArcFace FastAPI container, or a thin adapter wrapping AWS Rekognition / Azure Face).
 */
export class HttpFaceVerifier implements FaceVerifier {
  public readonly modelVersion = "insightface-arcface-buffalo_l";
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = 4500) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.timeoutMs = timeoutMs;
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Face verifier HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async liveness(
    frames: FaceCaptureFrame[],
    challenge: LivenessPrompt,
  ): Promise<LivenessCheckResult> {
    return this.postJson<LivenessCheckResult>("/v1/liveness", { frames, challenge });
  }

  async enrol(frames: FaceCaptureFrame[]): Promise<EnrolResult> {
    return this.postJson<EnrolResult>("/v1/enrol", { frames });
  }

  async verify(enrolledEmbedding: number[], frames: FaceCaptureFrame[]): Promise<VerifyResult> {
    return this.postJson<VerifyResult>("/v1/verify", {
      enrolled_embedding: enrolledEmbedding,
      frames,
    });
  }

  async compareWithPortalPhoto(
    enrolledEmbedding: number[],
    portalPhotoRef: string | null,
  ): Promise<{ score: number | null; compared: boolean }> {
    if (!portalPhotoRef) return { score: null, compared: false };
    return this.postJson<{ score: number | null; compared: boolean }>("/v1/compare-portal", {
      enrolled_embedding: enrolledEmbedding,
      portal_photo_url: portalPhotoRef,
    });
  }
}
