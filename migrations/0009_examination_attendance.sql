-- Phase 10+ Extension: Examination Attendance, Student Onboarding QR Pass & Invigilator Verification
-- Purely additive migration; leaves all lecture attendance tables untouched.

-- 1. Student Onboarding Profile & Printable Exam QR Pass
CREATE TABLE IF NOT EXISTS student_exam_passes (
  student_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  pass_version INTEGER NOT NULL DEFAULT 1 CHECK (pass_version >= 1),
  programme TEXT NULL,
  phone TEXT NULL,
  passport_photo_data TEXT NULL, -- Compact base64 data URL (JPEG/WebP) captured during onboarding
  photo_locked BOOLEAN NOT NULL DEFAULT FALSE,
  onboarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_student_exam_passes_updated_at ON student_exam_passes;
CREATE TRIGGER trg_student_exam_passes_updated_at
  BEFORE UPDATE ON student_exam_passes
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 2. Examination Sessions (linked to existing course_offerings and venues)
CREATE TABLE IF NOT EXISTS exam_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  offering_id UUID NOT NULL REFERENCES course_offerings(id) ON DELETE CASCADE,
  venue_id UUID NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
  exam_date DATE NOT NULL,
  scheduled_start TIMESTAMPTZ NOT NULL,
  scheduled_end TIMESTAMPTZ NOT NULL,
  exam_type TEXT NOT NULL DEFAULT 'final'
    CHECK (exam_type IN ('mid_semester', 'final', 'resit', 'practical')),
  state TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (state IN ('scheduled', 'open', 'closed')),
  opened_at TIMESTAMPTZ NULL,
  closed_at TIMESTAMPTZ NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_exam_sessions_time CHECK (scheduled_end > scheduled_start)
);

CREATE INDEX IF NOT EXISTS idx_exam_sessions_offering ON exam_sessions (offering_id, exam_date DESC);
CREATE INDEX IF NOT EXISTS idx_exam_sessions_state_date ON exam_sessions (state, exam_date DESC);

DROP TRIGGER IF EXISTS trg_exam_sessions_updated_at ON exam_sessions;
CREATE TRIGGER trg_exam_sessions_updated_at
  BEFORE UPDATE ON exam_sessions
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 3. Exam Invigilators (supports multiple examiners scanning simultaneously at different doors)
CREATE TABLE IF NOT EXISTS exam_invigilators (
  exam_session_id UUID NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'invigilator'
    CHECK (role IN ('chief_invigilator', 'invigilator')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (exam_session_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_invigilators_user ON exam_invigilators (user_id);

-- 4. Exam Attendance Register Records (one verified record per student per exam session)
CREATE TABLE IF NOT EXISTS exam_attendance_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_session_id UUID NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK (decision IN ('admitted', 'denied')),
  admitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  invigilator_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  booklet_or_seat_no TEXT NULL,
  is_registered BOOLEAN NOT NULL DEFAULT TRUE,
  lecture_attendance_pct DOUBLE PRECISION NULL,
  eligibility_threshold_pct DOUBLE PRECISION NOT NULL DEFAULT 75,
  override_reason TEXT NULL,
  flags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  student_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_exam_attendance_session_student UNIQUE (exam_session_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_attendance_session ON exam_attendance_records (exam_session_id, decision);
CREATE INDEX IF NOT EXISTS idx_exam_attendance_student ON exam_attendance_records (student_id, admitted_at DESC);

DROP TRIGGER IF EXISTS trg_exam_attendance_records_updated_at ON exam_attendance_records;
CREATE TRIGGER trg_exam_attendance_records_updated_at
  BEFORE UPDATE ON exam_attendance_records
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
