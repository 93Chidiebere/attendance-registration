-- Phase 7: Manual Overrides, Student Disputes, and Lecturer-Absent Evidence

-- 1. Individual Reason-Coded Manual Overrides (NO bulk-mark; capped per student per semester)
CREATE TABLE IF NOT EXISTS manual_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id UUID NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
  class_session_id UUID NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  semester_id UUID NOT NULL REFERENCES semesters(id) ON DELETE RESTRICT,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason_code TEXT NOT NULL CHECK (
    reason_code IN (
      'lost_phone',
      'dead_battery',
      'technical_failure',
      'non_biometric_verified',
      'medical_exception',
      'other'
    )
  ),
  note TEXT NULL,
  status TEXT NOT NULL CHECK (status IN ('approved', 'pending_hod_approval', 'rejected')),
  approved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ NULL,
  decision_note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_manual_overrides_student_semester
  ON manual_overrides (student_id, semester_id, status);
CREATE INDEX IF NOT EXISTS idx_manual_overrides_status
  ON manual_overrides (status, created_at DESC);

DROP TRIGGER IF EXISTS trg_manual_overrides_updated_at ON manual_overrides;
CREATE TRIGGER trg_manual_overrides_updated_at
  BEFORE UPDATE ON manual_overrides
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 2. Student Disputes on Rejected or Flagged Attendance Records
CREATE TABLE IF NOT EXISTS disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id UUID NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note TEXT NULL,
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted', 'resolved_present', 'resolved_late', 'rejected')),
  decided_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ NULL,
  decision_note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- At most one active submitted dispute per attendance record
CREATE UNIQUE INDEX IF NOT EXISTS uq_disputes_active_record
  ON disputes (record_id)
  WHERE status = 'submitted';

CREATE INDEX IF NOT EXISTS idx_disputes_status ON disputes (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_disputes_student ON disputes (student_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_disputes_updated_at ON disputes;
CREATE TRIGGER trg_disputes_updated_at
  BEFORE UPDATE ON disputes
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 3. Proximity-Verified "Lecturer Absent" Confirmations (Section 6.3)
CREATE TABLE IF NOT EXISTS lecturer_absent_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_session_id UUID NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  proximity_confidence TEXT NOT NULL CHECK (proximity_confidence IN ('high', 'medium')),
  network_matched BOOLEAN NOT NULL DEFAULT FALSE,
  distance_to_venue_m DOUBLE PRECISION NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_lecturer_absent_session_student UNIQUE (class_session_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_lecturer_absent_session
  ON lecturer_absent_reports (class_session_id, reported_at DESC);

DROP TRIGGER IF EXISTS trg_lecturer_absent_reports_updated_at ON lecturer_absent_reports;
CREATE TRIGGER trg_lecturer_absent_reports_updated_at
  BEFORE UPDATE ON lecturer_absent_reports
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
