# Admin & Registrar Operations Guide

**Audience:** University Registrar, Academic Affairs Admins, ICT Administrators, Internal Auditors  
**Portal URL:** `https://trinityattendance.online`

---

## 1. Initial Semester Setup (`/admin`)

1. Sign in via University Portal SSO with your **Admin / Registrar** account.
2. Open **Portal Import & Sessions** (`/admin`):
   - Review the **Pilot Launch Pre-Flight Readiness** card at the top — confirm all critical database, trigger, and security checks are green.
   - Click **Import Trinity Pilot Dataset** (for pilot testing) or paste/upload your official semester CSVs (`students`, `staff`, `courses`, `offerings`, `registrations`, `venues`, `slots`). Re-importing is **idempotent** — existing students and attendance records are never duplicated or wiped.
3. **Generate Class Sessions:**
   - Select the week/date range (e.g., Monday–Friday of the teaching week) and click **Generate Class Sessions**.
   - Team-taught courses automatically produce **one shared session** per timetable slot so co-lecturers never split attendance.

---

## 2. Managing Venues & Timetable (`/admin/venues`, `/admin/timetable`)

- **Venues (`/admin/venues`):** Maintain room name, building, capacity, campus coordinates, and optional Wi-Fi subnet CIDRs (`network_cidrs`).
- **Timetable (`/admin/timetable`):** Add or update recurring lecture slots. The system automatically blocks **venue double-booking** and **lecturer time clashes**.
- **Restricted Teaching Windows:** Evening hours (18:00–23:59) and Wednesday sports windows (15:00–18:00) are protected by default in `config_settings` so rescheduled classes cannot encroach on restricted campus windows.

---

## 3. Face Enrolment Review & Threshold Calibration (`/admin/face-thresholds`)

- Students whose initial selfie does not match their portal ID photo above `PORTAL_PHOTO_MATCH_THRESHOLD` are queued under **Pending Face Enrolment Reviews**.
- Review and **Approve** or **Reject** pending enrolments in one click (every decision is recorded in the immutable `audit_log`).
- Use the live **Score Distribution Histogram** to monitor match quality and tune `FACE_MATCH_THRESHOLD` without redeploying code.
- **NDPA 2023 Retention Purge:** Click **Run Retention Purge** (or schedule weekly) to delete expired flagged captures older than `RETENTION_FACE_CAPTURE_DAYS` (default 30 days).

---

## 4. Runtime Policy Toggles (`POST /api/settings`)

Every threshold and feature flag is live-tunable in `config_settings` (never hard-coded):

| Setting Key | Pilot Default | Purpose |
|---|---|---|
| `TOKEN_TTL_SECONDS` | `15` | Rotating opaque QR lifetime (seconds) |
| `ON_TIME_WINDOW_MIN` | `15` | Minutes after open counted as `Present` (after this = `Late`) |
| `SCAN_WINDOW_MIN` | `45` | Total minutes from session open during which latecomers can still scan |
| `FACE_VERIFICATION_ENABLED` | `true` | Require live face check on scan (with zero-penalty opt-out path) |
| `PROXIMITY_ENFORCEMENT_ENABLED` | `false` | Suspended for pilot; set `true` once Trinity ICT maps venue Wi-Fi VLAN CIDRs |
| `ELIGIBILITY_THRESHOLD_PCT` | `75` | Minimum attendance % required for exam eligibility |
| `EARLY_WARNING_THRESHOLD_PCT` | `80` | Attendance % below which students receive early-warning alerts |
| `OVERRIDE_CAP_PER_STUDENT_SEMESTER` | `3` | Overrides beyond this cap require HOD approval |
| `DEVICE_MAX_STUDENTS_PER_SESSION` | `1` | Multiple distinct students scanning on one phone triggers `shared_device` review |

---

## 5. NDPA 2023 Biometric Data Subject Requests

For any student requesting access to or deletion of their biometric data under NDPA 2023:
- **Export Biometric Record:** `GET /api/admin/students/<studentId>/biometrics` (returns consent history, template metadata, and flagged capture references — never raw embeddings).
- **Permanent Erasure:** `DELETE /api/admin/students/<studentId>/biometrics` (permanently deletes encrypted template + flagged captures, revokes biometric consent, and writes an immutable `audit_log` entry).

---

## 6. Reports, CSV Exports & Audit Log (`/reports`)

- **Student Exam Eligibility:** Filter by course, matric number, or **At-Risk Only (`<80%`)**, dispatch deduplicated **Early-Warning Notices**, or download **Eligibility CSV** (formula-injection safe for Excel). Cancelled classes are automatically excluded from denominators.
- **Lecturer Accountability:** Review held vs. scheduled classes, missed lectures, unauthorised ad-hoc sessions, and average open delay; export CSV for Senate/HOD meetings.
- **Operational Telemetry & Venue Health:** Monitor live scan latency `p50`/`p95`, error alerts, rate-limit blocks, and per-venue flagged rates.
- **Immutable Audit Log:** Admin and Auditor roles can inspect the append-only PostgreSQL audit log (`UPDATE`/`DELETE` blocked at database trigger level).
