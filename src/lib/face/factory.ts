import { getEnv } from "@/lib/env";
import { HttpFaceVerifier } from "@/lib/face/http-verifier";
import { LocalHeuristicFaceVerifier } from "@/lib/face/local-verifier";
import type { FaceVerifier } from "@/lib/face/types";

export function getFaceVerifier(): FaceVerifier {
  const env = getEnv();
  if (env.FACE_VERIFIER_PROVIDER === "http") {
    if (!env.FACE_VERIFIER_URL) {
      throw new Error("FACE_VERIFIER_URL is required when FACE_VERIFIER_PROVIDER=http");
    }
    return new HttpFaceVerifier(env.FACE_VERIFIER_URL);
  }
  return new LocalHeuristicFaceVerifier();
}
