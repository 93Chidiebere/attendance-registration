# Trinity University Pilot Launch & Sign-Off Checklist

**Target Pilot Scope:** 5 Departments (`CSC`, `MCB`, `BUS`, `ACC`, `MCM`), ~220–500 Students, 1–2 Semesters  
**Live Deployment:** `https://trinityattendance.online`  
**Automated Verification Command:** `npm run pilot:dry-run`

---

## A. Pre-Launch Technical Sign-Off (ICT Lead)

- [ ] `GET https://trinityattendance.online/api/health` returns `200 OK` (`database: ok`, `redis: ok` or intentional `disabled`).
- [ ] `GET https://trinityattendance.online/api/admin/readiness` returns **0 `fail`** checks (all 8 SQL migrations applied, `audit_log` immutability trigger active, non-default `SESSION_SECRET` & `BIOMETRIC_ENCRYPTION_KEY`, HTTPS + `COOKIE_SECURE=true`).
- [ ] Custom domain `trinityattendance.online` serves valid Let's Encrypt HTTPS (padlock visible on Android Chrome & iOS Safari).
- [ ] `npm run test` (unit + integration), `npm run test:load` (500-student burst, `p95 < 2,000 ms`, 0 duplicates), `npm run drill:backup` (100% row parity + post-restore audit trigger), and `npm run pilot:dry-run` all exit `0`.
- [ ] Automated daily encrypted PostgreSQL backups configured and restore procedure verified (`docs/backup-restore.md`).
- [ ] `BIOMETRIC_ENCRYPTION_KEY` securely stored in the university's offline secret vault (losing this key invalidates stored face templates).
- [ ] Scheduled jobs enabled: `sessions:sweep` (every 15m), `early-warning` (daily), `retention-purge` (weekly).

---

## B. Academic Data & Policy Sign-Off (Registrar / Academic Affairs)

- [ ] Official pilot department CSVs (or pilot seed dataset) imported via `/admin` and spot-checked for carryovers, team-taught courses, and GST general courses.
- [ ] All pilot venues created with accurate names, buildings, and capacities (`/admin/venues`).
- [ ] Timetable slots verified with zero room or lecturer clashes (`/admin/timetable`).
- [ ] Week-1 class sessions generated (`/admin`).
- [ ] Runtime policy thresholds confirmed in `config_settings`:
  - `ELIGIBILITY_THRESHOLD_PCT` (`75%`), `EARLY_WARNING_THRESHOLD_PCT` (`80%`)
  - `ON_TIME_WINDOW_MIN` (`15m`), `SCAN_WINDOW_MIN` (`45m`), `TOKEN_TTL_SECONDS` (`15s`)
  - `FACE_VERIFICATION_ENABLED` (`true`), `PROXIMITY_ENFORCEMENT_ENABLED` (`false` until venue Wi-Fi VLANs mapped)
  - `OVERRIDE_CAP_PER_STUDENT_SEMESTER` (`3`)

---

## C. NDPA 2023 & Governance Sign-Off (Data Protection Officer / Legal)

- [ ] `docs/privacy.md` (NDPA 2023 DPIA) reviewed and approved by Trinity University DPO.
- [ ] Consent text on `/student/enrol` approved and zero-penalty **Non-Biometric Opt-Out** verified.
- [ ] Biometric subject export (`GET /api/admin/students/[id]/biometrics`) and erasure (`DELETE /api/admin/students/[id]/biometrics`) tested.
- [ ] Internal Auditor account verified read-only across `/reports`, `/review`, `/hod/oversight`, and `/api/audit-log`.

---

## D. Live 2-Device Classroom Dry-Run (HOD + 1 Lecturer + 5 Test Students)

- [ ] Lecturer opens a scheduled class on `/lecturer` and projects live QR (tested both Fullscreen and **Compact Desk Mode**).
- [ ] Students enrol on Android Chrome and iOS Safari, scan live QR, and confirm **Present** / **Late** receipt.
- [ ] Lecturer observes **STUDENTS CHECKED IN** increment live within 2 seconds on the projector.
- [ ] Tested 1 non-biometric opted-out student approved via `/review`.
- [ ] Tested 1 individual manual override (`dead_battery`) and confirmed audit log entry.
- [ ] Lecturer closes session with topic note; Registrar exports **Eligibility CSV** and **Accountability CSV** on `/reports` and opens cleanly in Excel.

---

## E. Formal Pilot Go-Live Sign-Off

| Role | Name | Date | Signature / Approval |
|---|---|---|---|
| Registrar / Academic Affairs | | | |
| ICT Operations Lead | | | |
| Data Protection Officer (NDPA) | | | |
| Pilot Department HOD(s) | | | |
