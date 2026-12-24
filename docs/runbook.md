# Operations & Deployment Runbook

**System:** Trinity University Campus Attendance PWA  
**Live Pilot Domain:** `https://trinityattendance.online`  
**Hosting Stack:** Railway Hobby (Docker + PostgreSQL + Redis) / Self-Hosted Docker Compose alternative  
**Spec Reference:** Sections 14, 15, 16, 18, 19

---

## 1. System Architecture

| Component | Technology | Role |
|---|---|---|
| **Web + API Service** | Next.js 15 App Router (Node 22 Alpine Docker) | Serves installable PWA UI + `/api/*` REST & SSE endpoints |
| **Primary Database** | PostgreSQL 16+ (`pg` driver) | Authoritative store for academics, sessions, attendance, encrypted face templates, and immutable `audit_log` |
| **Cache / Rate Limit Store** | Redis 7+ (`ioredis`, optional) | Distributed sliding-window rate limits; graceful in-memory fallback if `REDIS_URL` is blank |
| **Biometric Verifier** | `LocalHeuristicFaceVerifier` (pilot) / `services/face-verifier` FastAPI container (production) | Isolated liveness & face embedding comparison behind `FaceVerifier` interface |

---

## 2. Required Production Environment Variables

| Variable | Required | Pilot / Production Value | Notes |
|---|---|---|---|
| `NODE_ENV` | Yes | `production` | Enforces strict secret validation & HSTS |
| `APP_URL` | Yes | `https://trinityattendance.online` | Public HTTPS origin (no trailing slash) |
| `DATABASE_URL` | Yes | `${{Postgres.DATABASE_URL}}` | Railway internal Postgres (or external `postgresql://...?sslmode=require`) |
| `REDIS_URL` | Optional | `${{Redis.REDIS_URL}}` | Leave empty to use in-memory rate-limit fallback |
| `SESSION_SECRET` | Yes | 64-char random hex | Signs httpOnly session cookies & QR state |
| `BIOMETRIC_ENCRYPTION_KEY` | Yes | 64-char random hex | Dedicated AES-256-GCM key for `face_templates` — **back up securely!** |
| `COOKIE_SECURE` | Yes | `true` | Mandatory over HTTPS |
| `AUTH_PROVIDER` | Yes | `mock` (pilot) / `oidc` or `saml` (full launch) | Controlled by `AuthAdapter` |
| `ALLOW_MOCK_SSO_IN_PILOT` | Pilot only | `true` (pilot) / `false` (production SSO) | Safety guardrail preventing accidental mock auth in production |
| `AUTO_MIGRATE` | Recommended | `true` | Automatically applies SQL migrations `0001`–`0008` on boot |
| `FACE_VERIFIER_PROVIDER` | Yes | `local` (pilot) / `http` (FastAPI sidecar) | If `http`, also set `FACE_VERIFIER_URL` |
| `INSTITUTION_*` | Optional | Defaults to Trinity University, Yaba, Lagos | Fully white-labelable without code edits |

Generate fresh cryptographic secrets locally:
```bash
node -e "console.log('SESSION_SECRET=' + require('crypto').randomBytes(32).toString('hex')); console.log('BIOMETRIC_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
```

---

## 3. Deploying Updates (Railway Hobby)

1. Push tested changes to `origin/main` (GitHub Actions CI verifies `typecheck`, `lint`, migrations on Postgres 16, unit/integration tests, and `next build`).
2. Railway detects the push, builds `Dockerfile` (multi-stage Node 22 Alpine, bundling `public/`, `migrations/`, `seeds/`, `.next/`), and waits for `GET /api/health` to return `200 OK` (configured in `railway.json`).
3. Verify post-deploy:
   - `GET https://trinityattendance.online/api/health` → `status: "ok"`, `database.status: "ok"`.
   - `GET https://trinityattendance.online/api/admin/readiness` (as Admin) → confirm zero `fail` checks.

### Self-Hosted Docker Compose Alternative (University Server / VPS)
```bash
cp .env.example .env
# Edit .env with production secrets & APP_URL
docker compose up -d --build
docker compose exec app npm run db:migrate
```

---

## 4. Scheduled Operational Jobs

Configure these three lightweight schedules (via Railway Cron service, GitHub Actions cron, or campus crontab):

| Job | Recommended Cadence | Mechanism |
|---|---|---|
| **Session Lifecycle Sweep** (marks un-opened past sessions `missed`, flags overdue open sessions) | Every 15 minutes during teaching hours (`07:00–20:00 WAT`) | `npm run sessions:sweep` or `POST /api/sessions/sweep` (Admin token) |
| **Early-Warning Attendance Sweep** (notifies students dropping below `EARLY_WARNING_THRESHOLD_PCT`, deduplicated 7 days) | Daily at `18:30 WAT` (Mon–Fri) | `POST /api/notifications/early-warning` (Admin/HOD) |
| **Flagged Face Capture Retention Purge** (NDPA 2023 compliance — purges captures older than `RETENTION_FACE_CAPTURE_DAYS=30`) | Weekly (Sunday `02:00 WAT`) | `POST /api/admin/face/retention-purge` (Admin) |
| **Encrypted Database Backup** | Daily (`03:00 WAT`) | `pg_dump -Fc` encrypted with AES-256 (see `docs/backup-restore.md`) |

---

## 5. Live Monitoring & Diagnostics

- **Health Probe:** `GET /api/health` — checks PostgreSQL `SELECT 1` + Redis `PING` + authoritative UTC server clock.
- **Pre-Flight Readiness:** `/admin` (`Pilot Launch Pre-Flight Readiness` card) or `GET /api/admin/readiness` (Admin/Auditor).
- **Operational Telemetry:** `/reports` (`Operational Telemetry & Venue Health` panel) or `GET /api/admin/metrics` (Admin/Auditor):
  - Scan validate & submit latency `p50` / `p95` (target `< 2,000 ms`).
  - Live error-rate spike alert badge.
  - 24h rate-limit blocks (`security.rate_limited`).
  - Per-venue flagged scan rate (highlights rooms with poor lighting or misconfigured Wi-Fi CIDRs).

---

## 6. Incident Triage Playbook

### Incident A: `/api/health` Returns `503 Database health check failed`
1. Open Railway → **Deploy Logs** and check the sanitized `"Health check failed"` log line.
2. Verify the **Postgres** service card is Online and `DATABASE_URL` resolves to `postgres.railway.internal`.
3. Verify `SESSION_SECRET` and `BIOMETRIC_ENCRYPTION_KEY` are ≥ 32 chars and `APP_URL` starts with `https://`.

### Incident B: Students Report False Face Rejections in a Specific Room
1. Open `/admin/face-thresholds` as Admin to inspect the live score histogram and pending enrolments.
2. Approve any legitimate `pending_admin_review` enrolments whose selfie differed from an outdated portal photo.
3. If lighting in a venue causes widespread borderline scores, adjust `FACE_MATCH_THRESHOLD` slightly via `/admin/face-thresholds` (every change is audit-logged), or instruct affected students to use the zero-penalty **Non-Biometric Opt-Out** (`/student/enrol`) verified via the lecturer's Review Queue.

### Incident C: Students Blocked by `RATE_LIMITED` (`429`)
1. Confirm `ATTEMPT_RATE_LIMIT_PER_DEVICE` (default `10`/min) in `config_settings`.
2. Per-IP limits are already campus-NAT-safe (`max(limit * 60, 600)`/min), so legitimate peers on campus Wi-Fi are not blocked by one abusive phone. If a shared lab/kiosk triggers throttling, check `/reports` audit log for `security.rate_limited`.

### Incident D: Safe Rollback
1. In Railway → **Deployments**, click the three dots on the previous green deployment → **Rollback**.
2. Because all database migrations (`0001`–`0008`) are strictly additive (no destructive column drops), application rollbacks remain schema-compatible.
3. For database-level recovery, follow `docs/backup-restore.md` (`pg_restore` + audit trigger verification).
