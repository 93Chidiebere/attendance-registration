# Privacy, Biometric Governance & NDPA 2023 Data Protection Impact Assessment (DPIA)

**Institution:** Trinity University, Yaba, Lagos (*"Building on the Rock"*)  
**System:** Campus Attendance Progressive Web App (PWA)  
**Applicable Law:** Nigeria Data Protection Act (NDPA) 2023 & Nigeria Data Protection Commission (NDPC) Guidelines  
**Document Version:** 1.0 (Pilot Hardening)

---

## 1. Purpose & Scope

This document serves as the Data Protection Impact Assessment (DPIA) and Privacy Reference required before enabling live biometric face verification in the Campus Attendance PWA (Build Specification §16).

The system records verified student attendance for timetabled classes and calculates academic attendance eligibility (default 75% threshold) while preventing proxy attendance and ensuring lecturer timetable accountability.

---

## 2. Personal & Sensitive Personal Data Inventory

Under the **Nigeria Data Protection Act (NDPA) 2023**, biometric data used for uniquely identifying a natural person is classified as **Sensitive Personal Data** (NDPA §30).

| Data Category | Examples | Classification | Source | Storage Location |
|---|---|---|---|---|
| **Academic Identity** | Name, matric/staff number, university email, role, level, department | Personal Data | University SSO / Portal Import | `users`, `roles_assignments`, `registrations` |
| **Attendance Events** | Session ID, timestamp (`UTC`), status (`present`/`late`/`pending_review`/`excused`), venue | Personal Data | Classroom scan & lecturer governance | `attendance_records`, `manual_overrides`, `disputes` |
| **Proximity & Device Signals** | Hashed device ID (`HMAC-SHA256`), campus IP/subnet match, coarse GPS distance (optional, never required indoors) | Personal Data | Student browser during active scan only | `devices`, `attendance_checks` |
| **Biometric Face Template** | Numerical embedding vector extracted during one-time enrolment | **Sensitive Personal Data (NDPA §30)** | One-time enrolment with explicit consent | `face_templates` (AES-256-GCM encrypted at rest) |
| **Flagged Face Captures** | Low-confidence or suspected spoof frame retained strictly for human review | **Sensitive Personal Data (NDPA §30)** | Failed/borderline liveness or face match | `flagged_face_captures` (auto-purged after `RETENTION_FACE_CAPTURE_DAYS`, default 30 days) |
| **Consent Records** | Consent version, timestamp, IP, explicit opt-in or opt-out choice | Compliance Record | Student enrolment flow (`/student/enrol`) | `consents` |
| **Audit Trail** | Actor ID, action, entity, before/after state, IP, timestamp | Institutional Compliance | System write paths | `audit_log` (append-only, immutable via PostgreSQL trigger) |

### Data We Explicitly Do **NOT** Collect or Retain
- **Clean verification selfie frames:** Discarded immediately in memory after embedding comparison — never written to disk, database, or logs.
- **Background location tracking:** Geolocation is requested only on-demand during an active attendance scan and is optional (denied geolocation falls back gracefully to campus Wi-Fi / QR + review queue per §7.2).
- **Raw secrets/biometrics in logs:** Structured Pino logging explicitly redacts cookies, tokens, `session_secret`, raw frames, and face embeddings.

---

## 3. Lawful Basis for Processing (NDPA 2023 §§25 & 30)

1. **Academic & Attendance Records:** Processing is necessary for the performance of an educational mandate and legitimate institutional interest (verifying class attendance and examination eligibility under Trinity University Academic Regulations).
2. **Biometric Face Templates:** Processed strictly on the basis of **explicit, informed, revocable consent** (NDPA §30(2)(a)).
   - Before any camera capture or template storage occurs, the student must review the clear plain-language notice on `/student/enrol` and explicitly record consent (`POST /api/face/consent`).
   - Students may withdraw biometric consent at any time without academic penalty.

---

## 4. Non-Biometric Supervised Alternative (Zero Academic Penalty)

To ensure consent is genuinely free under NDPA 2023, any student who declines face verification — or whose face cannot be reliably enrolled due to lighting, medical, religious, or accessibility reasons — may choose the **Non-Biometric Opt-Out** (`opted_out` state on `/student/enrol`):

- Opted-out students scan the rotating classroom QR code normally.
- Their attendance record is routed to the lecturer's **Review Queue** (`/review`) flagged `face_opted_out_supervised` so the lecturer confirms physical presence visually during or immediately after class.
- Approved supervised records count identically (100%) toward examination eligibility.

---

## 5. Technical & Organisational Security Safeguards

1. **Encryption at Rest:** Biometric embeddings in `face_templates` are encrypted with **AES-256-GCM** using a dedicated server-side key (`FACE_TEMPLATE_ENCRYPTION_KEY`) distinct from the database and session secrets (`src/lib/face/crypto.ts`).
2. **Encryption in Transit:** TLS 1.2+ enforced in production with `Strict-Transport-Security` (HSTS), `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and strict `Permissions-Policy`.
3. **Service Isolation:** Production face matching runs inside an isolated container (`services/face-verifier/`) with no direct internet egress and no raw-frame disk persistence.
4. **Access Control & Least Privilege:** Role-based access control (`student`, `course_rep`, `lecturer`, `hod`, `admin`, `auditor`) enforced on every API route and UI page; database roles operate without superuser privileges.
5. **Rate Limiting & Abuse Protection:** Per-device sliding-window rate limits (`ATTEMPT_RATE_LIMIT_PER_DEVICE`) protect scan and biometric endpoints against brute-force or replay attempts, with campus-NAT-safe per-IP limits.
6. **Immutable Audit Log:** All biometric enrolments, threshold changes, data exports, deletions, and overrides are recorded in `audit_log`, protected from `UPDATE`/`DELETE` by a PostgreSQL trigger (`prevent_audit_log_mutation()`).

---

## 6. Retention & Deletion Schedule

| Record Type | Retention Period | Purge Mechanism |
|---|---|---|
| Clean verification frames | **0 seconds** (in-memory only) | Never persisted |
| Liveness challenges (`liveness_challenges`) | Expires in 120 seconds | Automatic expiry check; periodic cleanup |
| Flagged face captures (`flagged_face_captures`) | **`RETENTION_FACE_CAPTURE_DAYS`** (default **30 days**) | Scheduled/admin purge (`POST /api/admin/face/retention-purge`) |
| Biometric face templates (`face_templates`) | Duration of active enrolment at Trinity University, or until consent withdrawal | Immediate erasure on student request or graduation/withdrawal (`DELETE /api/admin/students/[id]/biometrics`) |
| Attendance records & exam eligibility logs | Academic archive policy (typically 5–7 years post-graduation) | Institutional archive policy |
| Audit log (`audit_log`) | Append-only institutional compliance archive | Immutable in live DB; archived per registrar policy |

---

## 7. Data Subject Rights (NDPA 2023 Part VI)

Students and staff may exercise their NDPA 2023 rights via the Registrar / Data Protection Officer (`support@trinityuniversity.edu.ng`):

- **Right of Access & Portability:** Admin/DPO exports all biometric consent history, template metadata, and capture references for a student via `GET /api/admin/students/[id]/biometrics`.
- **Right to Rectification:** Students can contest inaccurate attendance records directly in-app via the **Dispute Workflow** (`/student/attendance` → `POST /api/records/[id]/dispute`) with HOD/Admin adjudication.
- **Right to Erasure & Consent Withdrawal:** Students may opt out on `/student/enrol`, and Admin/DPO can permanently delete all biometric templates and flagged captures via `DELETE /api/admin/students/[id]/biometrics` (logged in `audit_log`).

---

## 8. Risk Assessment & Mitigations

| Identified Risk | Likelihood | Impact | Mitigation in Place |
|---|---|---|---|
| Proxy attendance via shared screenshot | High | High | Opaque non-URL HMAC QR rotating every 15s + single-use bound ticket + venue Wi-Fi + liveness face match |
| Biometric template database leak | Low | High | AES-256-GCM encryption with separate key; templates are non-invertible vectors; zero raw images stored for clean scans |
| False rejection due to low-light lecture rooms or darker skin tones | Medium | High | Admin-calibrated threshold (`FACE_MATCH_THRESHOLD`) monitored via `/admin/face-thresholds` histogram + human review queue + supervised opt-out |
| Coerced biometric consent | Low | High | Prominent opt-out option with equal academic standing documented in student onboarding |
| Data breach or unauthorised access | Low | High | RBAC, httpOnly SameSite cookies, CSRF tokens, rate limits, immutable audit trail |

---

## 9. Incident Response & NDPC Notification

In the event of a confirmed personal data breach affecting biometric or student records:
1. **Immediate Containment (0–4 hours):** Revoke affected session/encryption keys, preserve `audit_log` snapshots, isolate affected service containers.
2. **Assessment (4–24 hours):** Determine scope of affected students and data categories using `audit_log` and operational telemetry (`/api/admin/metrics`).
3. **Regulatory Notification (≤ 72 hours):** Trinity University's Data Protection Officer (DPO) notifies the **Nigeria Data Protection Commission (NDPC)** within **72 hours** as required under NDPA 2023 §40, and notifies affected data subjects promptly if high risk to rights and freedoms is identified.
