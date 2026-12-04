-- Phase 3: QR Protocol Issuance Counter
-- Per Section 8: tokens are never stored long-term; store only issuance counters on class_sessions.

ALTER TABLE class_sessions
  ADD COLUMN IF NOT EXISTS qr_tokens_issued INTEGER NOT NULL DEFAULT 0 CHECK (qr_tokens_issued >= 0);
