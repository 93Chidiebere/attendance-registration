# Face Verification & Liveness Specification (`/docs/face.md`)

## 1. Architecture & `FaceVerifier` Interface
All biometric operations are isolated behind the [`FaceVerifier`](../src/lib/face/types.ts) interface:
- `liveness(frames, challenge)` — server-side active liveness & anti-replay check (`blink`, `turn_left`, `turn_right`)
- `enrol(frames)` — extracts a normalized embedding vector (never storing raw video)
- `verify(enrolledEmbedding, frames)` — computes cosine similarity in `[0, 1]` against the decrypted enrolled template
- `compareWithPortalPhoto(enrolledEmbedding, portalPhotoUrl)` — checks live enrolment against the verified university portal photo; below `PORTAL_PHOTO_MATCH_THRESHOLD` queues the enrolment for Admin review

### Providers
1. **Production Default (`FACE_VERIFIER_PROVIDER=http`)**: Calls the isolated containerised Python FastAPI microservice in [`services/face-verifier/`](../services/face-verifier/) running **InsightFace / ArcFace (`buffalo_l` ResNet-50, 512-d L2-normalized embeddings)** plus multi-frame optical flow & blink/head-pose liveness.
2. **Local / CI Deterministic Mode (`FACE_VERIFIER_PROVIDER=local`)**: Uses `LocalHeuristicFaceVerifier` for zero-GPU local development and CI tests, enforcing multi-frame digest uniqueness, temporal spread, inter-frame motion deltas, moiré/screen-replay detection, challenge kinematics, and normalized cosine similarity.
3. **Swapping a Managed Provider**: Implement `FaceVerifier` (or wrap AWS Rekognition / Azure AI Face behind the `/v1/*` contract in `services/face-verifier/`) with zero changes to `src/lib/attendance/service.ts`.

## 2. Thresholds & Expected FAR / FRR
Thresholds are **admin-tunable** via `config_settings` and `/admin/face-thresholds`:

| Setting | Pilot Default | Expected FAR (ArcFace `buffalo_l`) | Expected FRR (Real campus lighting) | Notes |
|---|---:|---:|---:|---|
| `FACE_MATCH_THRESHOLD` | `0.65` (cosine mapped to `[0, 1]`, equivalent to `0.30` raw cosine) | `< 0.1%` | `1–3%` | Tune upward to `0.68–0.70` if twins/lookalikes cause false accepts; downward to `0.62` only if poor lecture-hall lighting elevates false rejects. |
| `PORTAL_PHOTO_MATCH_THRESHOLD` | `0.60` | `< 0.5%` | `3–5%` | Lower than scan threshold because portal ID photos may be 1–4 years old; mismatches route to Admin review rather than hard-locking the student. |
| `LIVENESS_MAX_RETRIES` | `3` | — | — | After 3 failed liveness attempts, the UI offers a dispute / lecturer manual-override path. |

## 3. Edge Cases (Lighting, Glasses, Hijab, Twins, Low-End Cameras)
- **Low light & low-end Android cameras**: The PWA displays a framing oval and brightness check before capture, compresses frames client-side to keep payload small on 3G networks, and permits up to `LIVENESS_MAX_RETRIES`.
- **Glasses, hijab, heavy makeup**: ArcFace embeddings rely primarily on periocular, nasal bridge, and upper-face geometry, preserving accuracy with hijab and prescription glasses; remove dark sunglasses during the 2-second scan.
- **Identical twins**: Biometric scores between identical twins can approach `0.65–0.75`; the Admin score distribution histogram (`/admin/face-thresholds`) plus unique SSO login and `shared_device` flagging mitigate twin proxy attempts.
- **Non-biometric alternative (NDPA 2023)**: Students who cannot use a camera or object to biometric processing can select the supervised non-biometric alternative during consent; their scans route to `pending_review` (`non_biometric_supervised`) for lecturer verification.

## 4. Storage, Encryption & Retention
- **Embeddings**: Encrypted at rest using **AES-256-GCM** (`BIOMETRIC_ENCRYPTION_KEY`) in `face_templates.embedding_encrypted`.
- **Accepted scans**: Store **only** `face_score` and `liveness_passed` on `attendance_records` — raw frames are discarded immediately.
- **Flagged / failed attempts**: Encrypted single-frame evidence is stored in `flagged_face_captures` with `expires_at = now + RETENTION_FACE_CAPTURE_DAYS` (default **30 days**) and purged automatically by `/api/admin/face/retention-purge`.
- **Logs**: Pino redaction and audit-log sanitization strip `frames`, `raw_frame`, `faceFrames`, and `embedding` keys so biometric payloads never enter application logs.
