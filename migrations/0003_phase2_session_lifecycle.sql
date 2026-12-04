-- Phase 2: Class Sessions, Reschedule Requests, Cancellations, and Notifications
-- All timestamps stored in UTC (TIMESTAMPTZ); display conversion uses Africa/Lagos.

-- 1. Class Sessions (individual occurrences of timetable slots or approved/ad-hoc classes)
CREATE TABLE IF NOT EXISTS class_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id UUID NULL REFERENCES timetable_slots(id) ON DELETE SET NULL,
  offering_id UUID NOT NULL REFERENCES course_offerings(id) ON DELETE CASCADE,
  venue_id UUID NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
  lecturer_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  session_date DATE NOT NULL,
  scheduled_start TIMESTAMPTZ NOT NULL,
  scheduled_end TIMESTAMPTZ NOT NULL,
  state TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (state IN ('scheduled', 'open', 'closed', 'missed', 'cancelled', 'rescheduled')),
  opened_at TIMESTAMPTZ NULL,
  closed_at TIMESTAMPTZ NULL,
  opened_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  authorised BOOLEAN NOT NULL DEFAULT TRUE,
  unauthorised_reason TEXT NULL,
  session_secret TEXT NOT NULL, -- Server-held 256-bit hex secret; NEVER returned to clients
  note TEXT NULL,
  rescheduled_from_session_id UUID NULL REFERENCES class_sessions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_class_sessions_time CHECK (scheduled_end > scheduled_start)
);

-- Enforce one generated session per timetable slot per date (team-teaching shares one session)
CREATE UNIQUE INDEX IF NOT EXISTS uq_class_sessions_slot_date
  ON class_sessions (slot_id, session_date)
  WHERE slot_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_class_sessions_offering ON class_sessions (offering_id, scheduled_start DESC);
CREATE INDEX IF NOT EXISTS idx_class_sessions_lecturer ON class_sessions (lecturer_id, scheduled_start DESC);
CREATE INDEX IF NOT EXISTS idx_class_sessions_venue_time ON class_sessions (venue_id, scheduled_start, scheduled_end);
CREATE INDEX IF NOT EXISTS idx_class_sessions_state_start ON class_sessions (state, scheduled_start);
CREATE INDEX IF NOT EXISTS idx_class_sessions_date ON class_sessions (session_date);

DROP TRIGGER IF EXISTS trg_class_sessions_updated_at ON class_sessions;
CREATE TRIGGER trg_class_sessions_updated_at
  BEFORE UPDATE ON class_sessions
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 2. Reschedule Requests (submitted -> approved | rejected)
CREATE TABLE IF NOT EXISTS reschedule_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_session_id UUID NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
  slot_id UUID NULL REFERENCES timetable_slots(id) ON DELETE SET NULL,
  offering_id UUID NOT NULL REFERENCES course_offerings(id) ON DELETE CASCADE,
  new_start TIMESTAMPTZ NOT NULL,
  new_end TIMESTAMPTZ NOT NULL,
  new_venue_id UUID NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected')),
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  decided_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ NULL,
  decision_note TEXT NULL,
  spawned_session_id UUID NULL REFERENCES class_sessions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_reschedule_time CHECK (new_end > new_start),
  CONSTRAINT chk_reschedule_ref CHECK (class_session_id IS NOT NULL OR slot_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_reschedule_requests_status ON reschedule_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reschedule_requests_offering ON reschedule_requests (offering_id);
CREATE INDEX IF NOT EXISTS idx_reschedule_requests_requester ON reschedule_requests (requested_by);

DROP TRIGGER IF EXISTS trg_reschedule_requests_updated_at ON reschedule_requests;
CREATE TRIGGER trg_reschedule_requests_updated_at
  BEFORE UPDATE ON reschedule_requests
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 3. Cancellations (excluded from student attendance denominator)
CREATE TABLE IF NOT EXISTS cancellations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_session_id UUID NOT NULL UNIQUE REFERENCES class_sessions(id) ON DELETE CASCADE,
  reason_code TEXT NOT NULL CHECK (
    reason_code IN (
      'lecturer_illness',
      'public_holiday',
      'strike',
      'exam_period',
      'institutional_directive',
      'other'
    )
  ),
  note TEXT NULL,
  decided_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_cancellations_updated_at ON cancellations;
CREATE TRIGGER trg_cancellations_updated_at
  BEFORE UPDATE ON cancellations
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 4. Notifications (in-app + email/SMS queueable records)
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'email', 'sms')),
  type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications (user_id, read_at, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_type ON notifications (type, sent_at DESC);

DROP TRIGGER IF EXISTS trg_notifications_updated_at ON notifications;
CREATE TRIGGER trg_notifications_updated_at
  BEFORE UPDATE ON notifications
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
