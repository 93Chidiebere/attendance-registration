-- Phase 4: Student Scan Flow, Attempt Tickets, Attendance Records, Checks, and Devices
-- All timestamps stored in UTC (TIMESTAMPTZ) from the authoritative server clock.

-- 1. Devices (hashed client device identifiers, no raw fingerprint PII)
CREATE TABLE IF NOT EXISTS devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_hash TEXT NOT NULL UNIQUE,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  flags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_devices_updated_at ON devices;
CREATE TRIGGER trg_devices_updated_at
  BEFORE UPDATE ON devices
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 2. Single-Use Attempt Tickets bound to {student_id, session_id, device_id, ip} (Section 8)
CREATE TABLE IF NOT EXISTS attempt_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  ip TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  idempotency_key TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attempt_tickets_session_student
  ON attempt_tickets (session_id, student_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_attempt_tickets_expires ON attempt_tickets (expires_at);

DROP TRIGGER IF EXISTS trg_attempt_tickets_updated_at ON attempt_tickets;
CREATE TRIGGER trg_attempt_tickets_updated_at
  BEFORE UPDATE ON attempt_tickets
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 3. Attendance Records (one record per student per class session)
CREATE TABLE IF NOT EXISTS attendance_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_session_id UUID NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('present', 'late', 'left_early', 'pending_review', 'rejected')),
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  proximity_confidence TEXT NOT NULL DEFAULT 'unchecked'
    CHECK (proximity_confidence IN ('high', 'medium', 'low', 'unchecked')),
  network_matched BOOLEAN NOT NULL DEFAULT FALSE,
  gps_lat DOUBLE PRECISION NULL,
  gps_lng DOUBLE PRECISION NULL,
  gps_accuracy_m DOUBLE PRECISION NULL,
  distance_to_venue_m DOUBLE PRECISION NULL,
  device_id TEXT NULL,
  ip TEXT NULL,
  user_agent TEXT NULL,
  face_score DOUBLE PRECISION NULL,
  liveness_passed BOOLEAN NULL,
  verification_method TEXT NOT NULL DEFAULT 'scan' CHECK (verification_method IN ('scan', 'override')),
  flags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  reviewed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_attendance_records_session_student UNIQUE (class_session_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_attendance_records_session ON attendance_records (class_session_id, status);
CREATE INDEX IF NOT EXISTS idx_attendance_records_student ON attendance_records (student_id, checked_in_at DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_records_device ON attendance_records (class_session_id, device_id);

DROP TRIGGER IF EXISTS trg_attendance_records_updated_at ON attendance_records;
CREATE TRIGGER trg_attendance_records_updated_at
  BEFORE UPDATE ON attendance_records
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 4. Optional Second Checks (Section 7.4: exit_scan / random_check)
CREATE TABLE IF NOT EXISTS attendance_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id UUID NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('exit', 'random')),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  passed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attendance_checks_record ON attendance_checks (record_id);

DROP TRIGGER IF EXISTS trg_attendance_checks_updated_at ON attendance_checks;
CREATE TRIGGER trg_attendance_checks_updated_at
  BEFORE UPDATE ON attendance_checks
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
