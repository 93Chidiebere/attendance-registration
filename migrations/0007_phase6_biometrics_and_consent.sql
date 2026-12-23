-- Phase 6: Biometrics, Explicit Consent (NDPA 2023), Liveness Challenges, and Flagged Capture Retention

-- 1. Explicit Biometric & Privacy Consents (versioned, timestamped, revocable)
CREATE TABLE IF NOT EXISTS consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('biometric_face', 'non_biometric_alternative')),
  policy_version TEXT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_consents_user_active
  ON consents (user_id, type, granted_at DESC)
  WHERE revoked_at IS NULL;

DROP TRIGGER IF EXISTS trg_consents_updated_at ON consents;
CREATE TRIGGER trg_consents_updated_at
  BEFORE UPDATE ON consents
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 2. Encrypted Face Embedding Templates (NO raw video stored; AES-256-GCM encrypted at rest)
CREATE TABLE IF NOT EXISTS face_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  embedding_encrypted TEXT NULL,
  model_version TEXT NOT NULL,
  portal_match_score DOUBLE PRECISION NULL,
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'pending_admin_review', 'opted_out', 'revoked')),
  reviewed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_face_templates_status ON face_templates (status);

DROP TRIGGER IF EXISTS trg_face_templates_updated_at ON face_templates;
CREATE TRIGGER trg_face_templates_updated_at
  BEFORE UPDATE ON face_templates
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 3. Server-Issued Active Liveness Challenges (single-use random blink/turn prompts)
CREATE TABLE IF NOT EXISTS liveness_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('enrol', 'scan')),
  ticket_id UUID NULL REFERENCES attempt_tickets(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL CHECK (prompt IN ('blink', 'turn_left', 'turn_right')),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_liveness_challenges_user ON liveness_challenges (user_id, issued_at DESC);

DROP TRIGGER IF EXISTS trg_liveness_challenges_updated_at ON liveness_challenges;
CREATE TRIGGER trg_liveness_challenges_updated_at
  BEFORE UPDATE ON liveness_challenges
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 4. Short-Lived Encrypted Captures for Flagged / Failed Cases ONLY (retention-governed)
CREATE TABLE IF NOT EXISTS flagged_face_captures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id UUID NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  encrypted_artifact TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  purged_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_flagged_face_captures_expiry
  ON flagged_face_captures (expires_at)
  WHERE purged_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_flagged_face_captures_student ON flagged_face_captures (student_id);

DROP TRIGGER IF EXISTS trg_flagged_face_captures_updated_at ON flagged_face_captures;
CREATE TRIGGER trg_flagged_face_captures_updated_at
  BEFORE UPDATE ON flagged_face_captures
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
