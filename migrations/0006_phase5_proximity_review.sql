-- Phase 5: Proximity Evidence & Review Queue Enhancements

ALTER TABLE attempt_tickets
  ADD COLUMN IF NOT EXISTS token_fresh BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE attendance_records
  ADD COLUMN IF NOT EXISTS review_note TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_attendance_records_review_queue
  ON attendance_records (status, checked_in_at DESC)
  WHERE status IN ('pending_review', 'rejected');
