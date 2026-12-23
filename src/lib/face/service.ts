import crypto from "crypto";
import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser } from "@/lib/auth/types";
import { getRuntimeConfig } from "@/lib/config/service";
import { writeAuditLog } from "@/lib/audit/logger";
import { DomainError } from "@/lib/sessions/service";
import {
  decryptEmbedding,
  encryptBiometricPayload,
  encryptEmbedding,
} from "@/lib/face/crypto";
import { getFaceVerifier } from "@/lib/face/factory";
import {
  LIVENESS_PROMPTS,
  type FaceCaptureFrame,
  type FaceVerifier,
  type LivenessPrompt,
} from "@/lib/face/types";

export const CURRENT_BIOMETRIC_POLICY_VERSION = "ndpa-2023-v1.0";

export interface FaceStatusResponse {
  consentGranted: boolean;
  consentType: "biometric_face" | "non_biometric_alternative" | null;
  policyVersion: string | null;
  consentGrantedAt: string | null;
  templateStatus: "not_enrolled" | "active" | "pending_admin_review" | "opted_out" | "revoked";
  modelVersion: string | null;
  portalMatchScore: number | null;
  enrolledAt: string | null;
  faceVerificationEnabled: boolean;
}

export async function getStudentFaceStatus(
  db: DatabaseClient,
  studentId: string,
): Promise<FaceStatusResponse> {
  const [cfg, consentRes, tmplRes] = await Promise.all([
    getRuntimeConfig(db),
    db.query<{ type: "biometric_face" | "non_biometric_alternative"; policy_version: string; granted_at: string }>(
      `SELECT type, policy_version, granted_at::text AS granted_at
         FROM consents
        WHERE user_id = $1 AND revoked_at IS NULL
        ORDER BY granted_at DESC
        LIMIT 1`,
      [studentId],
    ),
    db.query<{
      status: FaceStatusResponse["templateStatus"];
      model_version: string;
      portal_match_score: number | null;
      enrolled_at: string;
    }>(
      `SELECT status, model_version, portal_match_score, enrolled_at::text AS enrolled_at
         FROM face_templates
        WHERE student_id = $1`,
      [studentId],
    ),
  ]);

  const consent = consentRes.rows[0];
  const tmpl = tmplRes.rows[0];

  return {
    consentGranted: Boolean(consent),
    consentType: consent?.type ?? null,
    policyVersion: consent?.policy_version ?? null,
    consentGrantedAt: consent?.granted_at ?? null,
    templateStatus: tmpl?.status ?? "not_enrolled",
    modelVersion: tmpl?.model_version ?? null,
    portalMatchScore: tmpl?.portal_match_score ?? null,
    enrolledAt: tmpl?.enrolled_at ?? null,
    faceVerificationEnabled: cfg.FACE_VERIFICATION_ENABLED,
  };
}

/**
 * Record explicit NDPA 2023 consent or opt into the non-biometric supervised alternative (Section 9 & 16).
 */
export async function recordFaceConsent(
  db: DatabaseClient,
  params: {
    user: AuthenticatedUser;
    mode: "biometric_face" | "non_biometric_alternative";
    policyVersion?: string;
    ip: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const policyVersion = params.policyVersion ?? CURRENT_BIOMETRIC_POLICY_VERSION;

  return db.transaction(async (tx) => {
    // Revoke prior active consent choices so only one active choice exists
    await tx.query(
      `UPDATE consents SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`,
      [params.user.id, now.toISOString()],
    );

    const consentRes = await tx.query<{
      id: string;
      type: string;
      policy_version: string;
      granted_at: string;
    }>(
      `INSERT INTO consents (user_id, type, policy_version, granted_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id, type, policy_version, granted_at::text AS granted_at`,
      [params.user.id, params.mode, policyVersion, now.toISOString()],
    );

    if (params.mode === "non_biometric_alternative") {
      // Remove any stored biometric embedding and mark opted_out for supervised verification
      await tx.query(
        `INSERT INTO face_templates (student_id, embedding_encrypted, model_version, status, enrolled_at)
         VALUES ($1, NULL, 'non-biometric', 'opted_out', $2)
         ON CONFLICT (student_id)
         DO UPDATE SET
           embedding_encrypted = NULL,
           model_version = 'non-biometric',
           status = 'opted_out',
           updated_at = NOW()`,
        [params.user.id, now.toISOString()],
      );
    }

    await writeAuditLog(tx, {
      actorId: params.user.id,
      action:
        params.mode === "biometric_face"
          ? "consent.biometric_granted"
          : "consent.non_biometric_selected",
      entityType: "consent",
      entityId: consentRes.rows[0]!.id,
      after: { type: params.mode, policy_version: policyVersion },
      ip: params.ip,
    });

    return consentRes.rows[0]!;
  });
}

/**
 * Issue a random server-side active liveness challenge (blink | turn_left | turn_right).
 */
export async function issueLivenessChallenge(
  db: DatabaseClient,
  params: {
    userId: string;
    purpose: "enrol" | "scan";
    ticketId?: string | null;
    now?: Date;
  },
): Promise<{
  challengeId: string;
  prompt: LivenessPrompt;
  instruction: string;
  expiresAt: string;
}> {
  const now = params.now ?? new Date();
  const prompt = LIVENESS_PROMPTS[crypto.randomInt(0, LIVENESS_PROMPTS.length)]!;
  const expiresAt = new Date(now.getTime() + 120_000);

  const res = await db.query<{ id: string }>(
    `INSERT INTO liveness_challenges (user_id, purpose, ticket_id, prompt, issued_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      params.userId,
      params.purpose,
      params.ticketId ?? null,
      prompt,
      now.toISOString(),
      expiresAt.toISOString(),
    ],
  );

  const instructions: Record<LivenessPrompt, string> = {
    blink: "Look straight at the camera and blink naturally twice.",
    turn_left: "Look at the camera, then slowly turn your head slightly to the left.",
    turn_right: "Look at the camera, then slowly turn your head slightly to the right.",
  };

  return {
    challengeId: res.rows[0]!.id,
    prompt,
    instruction: instructions[prompt],
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * One-time student face enrolment (Section 6.2 & 9):
 * 1. Requires explicit active biometric consent.
 * 2. Verifies server-issued liveness challenge.
 * 3. Computes face embedding and compares against verified portal photo.
 *    - Score >= PORTAL_PHOTO_MATCH_THRESHOLD (or no portal photo configured): status = 'active'
 *    - Score < PORTAL_PHOTO_MATCH_THRESHOLD: status = 'pending_admin_review'
 * 4. Stores ONLY encrypted embedding template (no raw video).
 */
export async function enrolStudentFace(
  db: DatabaseClient,
  params: {
    user: AuthenticatedUser;
    challengeId: string;
    frames: FaceCaptureFrame[];
    ip: string;
    verifier?: FaceVerifier;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const verifier = params.verifier ?? getFaceVerifier();
  const cfg = await getRuntimeConfig(db);

  // 1. Verify active biometric consent
  const consentRes = await db.query<{ id: string }>(
    `SELECT id FROM consents
      WHERE user_id = $1 AND type = 'biometric_face' AND revoked_at IS NULL
      LIMIT 1`,
    [params.user.id],
  );
  if (consentRes.rows.length === 0) {
    throw new DomainError(
      "CONSENT_REQUIRED",
      "Explicit biometric consent is required before enrolling your face.",
      403,
    );
  }

  // 2. Load & validate liveness challenge
  const chalRes = await db.query<{
    id: string;
    user_id: string;
    purpose: string;
    prompt: LivenessPrompt;
    expires_at: string | Date;
    consumed_at: string | Date | null;
    retry_count: number;
  }>(
    `SELECT id, user_id, purpose, prompt, expires_at, consumed_at, retry_count
       FROM liveness_challenges
      WHERE id = $1`,
    [params.challengeId],
  );
  const challenge = chalRes.rows[0];
  if (!challenge || challenge.user_id !== params.user.id || challenge.purpose !== "enrol") {
    throw new DomainError("CHALLENGE_INVALID", "Invalid enrolment liveness challenge.", 400);
  }
  if (challenge.consumed_at !== null) {
    throw new DomainError("CHALLENGE_INVALID", "This liveness challenge was already used.", 409);
  }
  if (now.getTime() > new Date(challenge.expires_at).getTime()) {
    throw new DomainError(
      "CHALLENGE_EXPIRED",
      "Liveness challenge expired. Please request a fresh prompt.",
      400,
    );
  }
  if (challenge.retry_count >= cfg.LIVENESS_MAX_RETRIES) {
    throw new DomainError(
      "LIVENESS_RETRIES_EXCEEDED",
      "Maximum liveness retries reached. Move to better lighting and restart enrolment, or choose the supervised non-biometric path.",
      429,
    );
  }

  // 3. Server-side liveness verification
  const livenessRes = await verifier.liveness(params.frames, challenge.prompt);
  if (!livenessRes.passed) {
    await db.query(
      `UPDATE liveness_challenges SET retry_count = retry_count + 1 WHERE id = $1`,
      [challenge.id],
    );
    throw new DomainError("LIVENESS_FAILED", livenessRes.reason, 403, {
      attackType: livenessRes.attackType,
      retriesRemaining: Math.max(0, cfg.LIVENESS_MAX_RETRIES - (challenge.retry_count + 1)),
    });
  }

  // 4. Compute embedding and compare with verified portal photo
  const enrolled = await verifier.enrol(params.frames);
  const userPhotoRes = await db.query<{ portal_photo_url: string | null }>(
    `SELECT portal_photo_url FROM users WHERE id = $1`,
    [params.user.id],
  );
  const portalPhotoUrl = userPhotoRes.rows[0]?.portal_photo_url ?? null;
  const portalCompare = await verifier.compareWithPortalPhoto(enrolled.embedding, portalPhotoUrl);

  const needsAdminReview =
    portalCompare.compared &&
    portalCompare.score !== null &&
    portalCompare.score < cfg.PORTAL_PHOTO_MATCH_THRESHOLD;

  const status = needsAdminReview ? "pending_admin_review" : "active";
  const encryptedTemplate = encryptEmbedding(enrolled.embedding);

  return db.transaction(async (tx) => {
    await tx.query(`UPDATE liveness_challenges SET consumed_at = $2 WHERE id = $1`, [
      challenge.id,
      now.toISOString(),
    ]);

    const tmplRes = await tx.query<{
      id: string;
      status: string;
      model_version: string;
      portal_match_score: number | null;
      enrolled_at: string;
    }>(
      `INSERT INTO face_templates (student_id, embedding_encrypted, model_version, portal_match_score, enrolled_at, status)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (student_id)
       DO UPDATE SET
         embedding_encrypted = EXCLUDED.embedding_encrypted,
         model_version = EXCLUDED.model_version,
         portal_match_score = EXCLUDED.portal_match_score,
         enrolled_at = EXCLUDED.enrolled_at,
         status = EXCLUDED.status,
         reviewed_by = NULL,
         reviewed_at = NULL,
         updated_at = NOW()
       RETURNING id, status, model_version, portal_match_score, enrolled_at::text AS enrolled_at`,
      [
        params.user.id,
        encryptedTemplate,
        enrolled.modelVersion,
        portalCompare.score,
        now.toISOString(),
        status,
      ],
    );

    if (needsAdminReview) {
      // Store short-lived encrypted capture ONLY for flagged review, governed by retention
      const expiresAt = new Date(
        now.getTime() + cfg.RETENTION_FACE_CAPTURE_DAYS * 86_400_000,
      );
      await tx.query(
        `INSERT INTO flagged_face_captures (record_id, student_id, reason, encrypted_artifact, expires_at)
         VALUES (NULL, $1, 'enrolment_portal_photo_mismatch', $2, $3)`,
        [
          params.user.id,
          encryptBiometricPayload(params.frames[0]?.dataBase64.slice(0, 65_000) ?? ""),
          expiresAt.toISOString(),
        ],
      );
    }

    await writeAuditLog(tx, {
      actorId: params.user.id,
      action: needsAdminReview ? "face.enrol_pending_review" : "face.enrol_active",
      entityType: "face_template",
      entityId: tmplRes.rows[0]!.id,
      after: {
        status,
        model_version: enrolled.modelVersion,
        portal_match_score: portalCompare.score,
      },
      ip: params.ip,
    });

    return {
      template: tmplRes.rows[0]!,
      needsAdminReview,
      message: needsAdminReview
        ? "Face captured, but the match against your portal photo was below threshold. Your enrolment has been queued for Admin verification."
        : "Face enrolment complete! You are ready to mark classroom attendance.",
    };
  });
}

export interface ScanFaceVerificationOutcome {
  mode: "verified" | "opted_out" | "disabled";
  faceScore: number | null;
  livenessPassed: boolean | null;
  flags: string[];
}

/**
 * Verify a student's live face frames + liveness challenge during attendance scan submission.
 * Never persists raw frames on accepted scans; stores encrypted capture with retention expiry ONLY on failed/flagged cases.
 */
export async function verifyStudentFaceAtScan(
  db: DatabaseClient,
  params: {
    studentId: string;
    ticketId: string;
    challengeId?: string;
    frames?: FaceCaptureFrame[];
    ip: string;
    verifier?: FaceVerifier;
    now?: Date;
  },
): Promise<ScanFaceVerificationOutcome> {
  const now = params.now ?? new Date();
  const cfg = await getRuntimeConfig(db);

  if (!cfg.FACE_VERIFICATION_ENABLED) {
    return { mode: "disabled", faceScore: null, livenessPassed: null, flags: [] };
  }

  const tmplRes = await db.query<{
    id: string;
    embedding_encrypted: string | null;
    status: string;
  }>(
    `SELECT id, embedding_encrypted, status FROM face_templates WHERE student_id = $1`,
    [params.studentId],
  );
  const tmpl = tmplRes.rows[0];

  if (!tmpl || tmpl.status === "revoked") {
    throw new DomainError(
      "FACE_NOT_ENROLLED",
      "Please complete one-time face enrolment (or select the supervised non-biometric option) before marking attendance.",
      403,
    );
  }

  if (tmpl.status === "opted_out") {
    return {
      mode: "opted_out",
      faceScore: null,
      livenessPassed: null,
      flags: ["non_biometric_supervised"],
    };
  }

  if (tmpl.status === "pending_admin_review" || !tmpl.embedding_encrypted) {
    throw new DomainError(
      "FACE_PENDING_REVIEW",
      "Your face enrolment is awaiting Admin review against your portal photo. Ask your lecturer for a supervised check-in.",
      403,
    );
  }

  if (!params.challengeId || !params.frames || params.frames.length === 0) {
    throw new DomainError(
      "LIVENESS_FAILED",
      "Live face capture and liveness challenge are required to complete check-in.",
      400,
    );
  }

  const chalRes = await db.query<{
    id: string;
    user_id: string;
    purpose: string;
    ticket_id: string | null;
    prompt: LivenessPrompt;
    expires_at: string | Date;
    consumed_at: string | Date | null;
    retry_count: number;
  }>(
    `SELECT id, user_id, purpose, ticket_id, prompt, expires_at, consumed_at, retry_count
       FROM liveness_challenges
      WHERE id = $1`,
    [params.challengeId],
  );
  const challenge = chalRes.rows[0];
  if (
    !challenge ||
    challenge.user_id !== params.studentId ||
    challenge.purpose !== "scan" ||
    (challenge.ticket_id && challenge.ticket_id !== params.ticketId)
  ) {
    throw new DomainError("CHALLENGE_INVALID", "Invalid scan liveness challenge.", 400);
  }
  if (challenge.consumed_at !== null) {
    throw new DomainError("CHALLENGE_INVALID", "Liveness challenge already consumed.", 409);
  }
  if (now.getTime() > new Date(challenge.expires_at).getTime()) {
    throw new DomainError("CHALLENGE_EXPIRED", "Liveness challenge expired. Please retry.", 400);
  }
  if (challenge.retry_count >= cfg.LIVENESS_MAX_RETRIES) {
    throw new DomainError(
      "LIVENESS_RETRIES_EXCEEDED",
      "Maximum liveness retries reached. You may request a lecturer override or submit a dispute.",
      429,
    );
  }

  const verifier = params.verifier ?? getFaceVerifier();
  const livenessRes = await verifier.liveness(params.frames, challenge.prompt);

  if (!livenessRes.passed) {
    const newRetries = challenge.retry_count + 1;
    const expiresAt = new Date(now.getTime() + cfg.RETENTION_FACE_CAPTURE_DAYS * 86_400_000);
    await db.transaction(async (tx) => {
      await tx.query(`UPDATE liveness_challenges SET retry_count = $2 WHERE id = $1`, [
        challenge.id,
        newRetries,
      ]);
      await tx.query(
        `INSERT INTO flagged_face_captures (record_id, student_id, reason, encrypted_artifact, expires_at)
         VALUES (NULL, $1, $2, $3, $4)`,
        [
          params.studentId,
          `liveness_failed:${livenessRes.attackType}`,
          encryptBiometricPayload(params.frames![0]?.dataBase64.slice(0, 65_000) ?? ""),
          expiresAt.toISOString(),
        ],
      );
      await writeAuditLog(tx, {
        actorId: params.studentId,
        action: "face.liveness_failed",
        entityType: "liveness_challenge",
        entityId: challenge.id,
        after: { attackType: livenessRes.attackType, retryCount: newRetries },
        ip: params.ip,
      });
    });

    throw new DomainError("LIVENESS_FAILED", livenessRes.reason, 403, {
      attackType: livenessRes.attackType,
      retriesRemaining: Math.max(0, cfg.LIVENESS_MAX_RETRIES - newRetries),
    });
  }

  const enrolledVec = decryptEmbedding(tmpl.embedding_encrypted);
  const verifyRes = await verifier.verify(enrolledVec, params.frames);

  if (verifyRes.score < cfg.FACE_MATCH_THRESHOLD) {
    const newRetries = challenge.retry_count + 1;
    const expiresAt = new Date(now.getTime() + cfg.RETENTION_FACE_CAPTURE_DAYS * 86_400_000);
    await db.transaction(async (tx) => {
      await tx.query(`UPDATE liveness_challenges SET retry_count = $2 WHERE id = $1`, [
        challenge.id,
        newRetries,
      ]);
      await tx.query(
        `INSERT INTO flagged_face_captures (record_id, student_id, reason, encrypted_artifact, expires_at)
         VALUES (NULL, $1, 'face_mismatch', $2, $3)`,
        [
          params.studentId,
          encryptBiometricPayload(params.frames![0]?.dataBase64.slice(0, 65_000) ?? ""),
          expiresAt.toISOString(),
        ],
      );
      await writeAuditLog(tx, {
        actorId: params.studentId,
        action: "face.verify_mismatch",
        entityType: "liveness_challenge",
        entityId: challenge.id,
        after: { faceScore: verifyRes.score, threshold: cfg.FACE_MATCH_THRESHOLD },
        ip: params.ip,
      });
    });

    throw new DomainError(
      "FACE_MISMATCH",
      "Face did not match your enrolled template. Check lighting, remove obstructions if possible, retry, or request a lecturer override.",
      403,
      {
        score: verifyRes.score,
        retriesRemaining: Math.max(0, cfg.LIVENESS_MAX_RETRIES - newRetries),
      },
    );
  }

  await db.query(`UPDATE liveness_challenges SET consumed_at = $2 WHERE id = $1`, [
    challenge.id,
    now.toISOString(),
  ]);

  return {
    mode: "verified",
    faceScore: verifyRes.score,
    livenessPassed: true,
    flags: [],
  };
}

/**
 * Admin tool: review face score distributions so pilot staff can tune FACE_MATCH_THRESHOLD (Section 9).
 */
export async function getFaceMetricsForAdmin(db: DatabaseClient) {
  const cfg = await getRuntimeConfig(db);

  const [scoresRes, pendingEnrolRes, capturesRes] = await Promise.all([
    db.query<{ face_score: number; status: string; liveness_passed: boolean | null }>(
      `SELECT face_score, status, liveness_passed
         FROM attendance_records
        WHERE face_score IS NOT NULL`,
    ),
    db.query<{
      student_id: string;
      matric_no: string;
      name: string;
      portal_match_score: number | null;
      enrolled_at: string;
    }>(
      `SELECT ft.student_id, u.matric_or_staff_no AS matric_no, u.name,
              ft.portal_match_score, ft.enrolled_at::text AS enrolled_at
         FROM face_templates ft
         JOIN users u ON u.id = ft.student_id
        WHERE ft.status = 'pending_admin_review'
        ORDER BY ft.enrolled_at DESC`,
    ),
    db.query<{ active_captures: number; expired_unpurged: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE purged_at IS NULL)::int AS active_captures,
         COUNT(*) FILTER (WHERE purged_at IS NULL AND expires_at <= NOW())::int AS expired_unpurged
       FROM flagged_face_captures`,
    ),
  ]);

  // 10 histogram bins: [0.0-0.1), ..., [0.9-1.0]
  const buckets = Array.from({ length: 10 }, (_, i) => ({
    range: `${(i / 10).toFixed(1)}–${((i + 1) / 10).toFixed(1)}`,
    count: 0,
  }));
  for (const row of scoresRes.rows) {
    const idx = Math.min(9, Math.max(0, Math.floor(Number(row.face_score) * 10)));
    buckets[idx]!.count++;
  }

  return {
    faceVerificationEnabled: cfg.FACE_VERIFICATION_ENABLED,
    faceMatchThreshold: cfg.FACE_MATCH_THRESHOLD,
    portalPhotoMatchThreshold: cfg.PORTAL_PHOTO_MATCH_THRESHOLD,
    retentionDays: cfg.RETENTION_FACE_CAPTURE_DAYS,
    totalScoredScans: scoresRes.rows.length,
    histogram: buckets,
    pendingEnrolments: pendingEnrolRes.rows,
    flaggedCaptures: capturesRes.rows[0] ?? { active_captures: 0, expired_unpurged: 0 },
  };
}

/**
 * Admin decision on a student's pending_admin_review face enrolment.
 */
export async function decideFaceEnrolment(
  db: DatabaseClient,
  params: {
    studentId: string;
    decision: "active" | "revoked";
    actor: AuthenticatedUser;
    ip: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const res = await db.query<{ id: string; status: string }>(
    `UPDATE face_templates
        SET status = $2,
            reviewed_by = $3,
            reviewed_at = $4,
            embedding_encrypted = CASE WHEN $2 = 'revoked' THEN NULL ELSE embedding_encrypted END
      WHERE student_id = $1
      RETURNING id, status`,
    [params.studentId, params.decision, params.actor.id, now.toISOString()],
  );
  if (!res.rows[0]) {
    throw new DomainError("NOT_FOUND", "Face enrolment record not found.", 404);
  }
  await writeAuditLog(db, {
    actorId: params.actor.id,
    action: `face.enrolment_${params.decision}`,
    entityType: "face_template",
    entityId: res.rows[0].id,
    after: { studentId: params.studentId, status: params.decision },
    ip: params.ip,
  });
  return res.rows[0];
}

/**
 * Retention enforcement job (Section 9 & 16): purges encrypted artifacts past RETENTION_FACE_CAPTURE_DAYS.
 */
export async function purgeExpiredFaceCaptures(
  db: DatabaseClient,
  params: { now?: Date; actorId?: string | null; ip?: string | null },
) {
  const now = params.now ?? new Date();
  const res = await db.query<{ id: string }>(
    `UPDATE flagged_face_captures
        SET encrypted_artifact = '',
            purged_at = $1
      WHERE purged_at IS NULL
        AND expires_at <= $1
      RETURNING id`,
    [now.toISOString()],
  );

  await writeAuditLog(db, {
    actorId: params.actorId ?? null,
    action: "face.retention_purge",
    entityType: "flagged_face_captures",
    entityId: now.toISOString(),
    after: { purgedCount: res.rows.length },
    ip: params.ip ?? null,
  });

  return { purgedCount: res.rows.length };
}

/**
 * NDPA 2023 Subject Access Export (Section 16): admin export of biometric data held per student.
 */
export async function exportStudentBiometricData(
  db: DatabaseClient,
  params: { studentId: string; actor: AuthenticatedUser; ip: string },
) {
  const [userRes, consentsRes, tmplRes, capturesRes] = await Promise.all([
    db.query<{ id: string; matric_or_staff_no: string; name: string; email: string }>(
      `SELECT id, matric_or_staff_no, name, email FROM users WHERE id = $1`,
      [params.studentId],
    ),
    db.query(
      `SELECT id, type, policy_version, granted_at, revoked_at
         FROM consents WHERE user_id = $1 ORDER BY granted_at DESC`,
      [params.studentId],
    ),
    db.query(
      `SELECT id, model_version, portal_match_score, enrolled_at, status,
              (embedding_encrypted IS NOT NULL) AS has_encrypted_template
         FROM face_templates WHERE student_id = $1`,
      [params.studentId],
    ),
    db.query(
      `SELECT id, record_id, reason, expires_at, purged_at, created_at
         FROM flagged_face_captures WHERE student_id = $1 ORDER BY created_at DESC`,
      [params.studentId],
    ),
  ]);

  if (!userRes.rows[0]) {
    throw new DomainError("NOT_FOUND", "Student not found.", 404);
  }

  await writeAuditLog(db, {
    actorId: params.actor.id,
    action: "biometrics.ndpa_export",
    entityType: "user",
    entityId: params.studentId,
    after: { exportedAt: new Date().toISOString() },
    ip: params.ip,
  });

  return {
    student: userRes.rows[0],
    consents: consentsRes.rows,
    faceTemplate: tmplRes.rows[0] ?? null,
    flaggedCaptures: capturesRes.rows,
    exportedAtUtc: new Date().toISOString(),
  };
}

/**
 * NDPA 2023 Erasure / Withdrawal Path (Section 16): deletes template, revokes consent, purges captures.
 */
export async function deleteStudentBiometricData(
  db: DatabaseClient,
  params: { studentId: string; actor: AuthenticatedUser; ip: string; now?: Date },
) {
  const now = params.now ?? new Date();
  return db.transaction(async (tx) => {
    const delTmpl = await tx.query(
      `DELETE FROM face_templates WHERE student_id = $1 RETURNING id`,
      [params.studentId],
    );
    const revConsents = await tx.query(
      `UPDATE consents SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL RETURNING id`,
      [params.studentId, now.toISOString()],
    );
    const delCaptures = await tx.query(
      `DELETE FROM flagged_face_captures WHERE student_id = $1 RETURNING id`,
      [params.studentId],
    );

    await writeAuditLog(tx, {
      actorId: params.actor.id,
      action: "biometrics.ndpa_delete",
      entityType: "user",
      entityId: params.studentId,
      after: {
        templatesDeleted: delTmpl.rows.length,
        consentsRevoked: revConsents.rows.length,
        capturesDeleted: delCaptures.rows.length,
      },
      ip: params.ip,
    });

    return {
      deleted: true,
      templatesDeleted: delTmpl.rows.length,
      consentsRevoked: revConsents.rows.length,
      capturesDeleted: delCaptures.rows.length,
    };
  });
}
