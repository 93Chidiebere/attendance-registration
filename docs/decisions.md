# Architecture & Product Decisions

This document records deviations from specification `DEFAULT` choices and institution-specific product decisions made during the pilot build.

## ADR-001: Unified Next.js App Router + REST Route Handlers
- **Spec Default (Section 14):** TypeScript Next.js frontend + TypeScript REST API (same repo or separate service) with Zod validation and structured logging.
- **Decision:** Single TypeScript Next.js (App Router) codebase hosting both the installable PWA and JSON REST API under `/api/*`, with shared Zod schemas, Pino structured logging, and a clear service layer under `src/lib/`.
- **Rationale:** Keeps deployment simple for the pilot, eliminates cross-origin cookie/CSRF complexity, keeps student scan bundle weight minimal, and allows splitting heavy workers (like the containerised `FaceVerifier` service in Phase 6) cleanly behind interfaces.
- **API Route Convention:** All JSON REST endpoints are served under `/api/*` (e.g., `/api/auth/login`, `/api/auth/callback`, `/api/auth/logout`, `/api/me`, `/api/config`, `/api/health`) to cleanly separate API handlers from PWA pages.

## ADR-002: PostgreSQL Primary + Optional PGlite Embedded Mode for Zero-Config Local/Unit Testing
- **Spec Requirement (Section 10):** Use PostgreSQL with migrations, UUID primary keys, UTC timestamps, and database-enforced append-only `audit_log`.
- **Decision:** Production, staging, Docker Compose, and GitHub Actions CI run against standard PostgreSQL via `pg` (`DATABASE_URL=postgresql://...`). Our database client (`src/lib/db/client.ts`) additionally supports `DATABASE_URL=pglite://...` (in-process compiled PostgreSQL via `@electric-sql/pglite`) so developers and automated test runs execute the exact same PostgreSQL DDL, `JSONB`, `TIMESTAMPTZ`, and PL/pgSQL `BEFORE UPDATE OR DELETE` immutability triggers even when a local Docker daemon is stopped.
- **Rationale:** Preserves 100% PostgreSQL SQL and trigger fidelity without introducing SQLite dialect divergence.

## ADR-003: Institution Branding & Campus Customisation via Configuration (Trinity University)
- **Spec Requirement (Section 1):** Never hard-code secrets, thresholds, or institution-specific values.
- **Decision:** Institution identity (name, motto, campus, timezone, brand palette, logo, campus photo, support email) is driven by environment configuration (`src/lib/env.ts`) and database `config_settings` (`src/lib/config/`), seeded with Trinity University (Yaba, Lagos — *"Building on the Rock"*) defaults in `.env.example`. Even `/manifest.webmanifest` is dynamically generated from institution configuration.

## ADR-004: Trinity University Campus Constraints (QR, Proximity & Borrowed Phones)
Confirmed with the product owner before Phase 0 (affecting Phases 3, 4, 5, and 6):
1. **Opaque Non-URL Rotating QR (In-App Scanner Primary):** To prevent students from copying and forwarding QR links on WhatsApp/email while still stopping hostel photo-sharing, the QR encodes an opaque signed token (no `https://` URL) that rotates silently in the background. Students still scan **only once** on arrival (including late arrivals delayed by Lagos traffic within configurable `SCAN_WINDOW_MIN`), and lecturers may display the QR in a compact window or on their own tablet/phone at the front desk to avoid distracting lecture slides.
2. **Compact Campus Proximity Policy:** Trinity University Yaba hostels sit within ~20 m of lecture rooms, so indoor GPS cannot separate classrooms from hostels. GPS is strictly an off-campus sanity check (soft signal), while classroom-level presence relies on rotating opaque QR + venue Wi-Fi IP CIDRs (where segregated) + live face verification + live checked-in headcount visible to the lecturer.
3. **Strict Authenticated Identity Without Device Binding:** Per Spec §6.2, matric numbers always come from the authenticated SSO session (never a free-text input). Accounts are **not** bound to a single device and there is no kiosk/lend-a-phone bypass: a student whose battery dies simply logs in with their own credentials on a classmate's phone, completes face verification, and logs out. `DEVICE_MAX_STUDENTS_PER_SESSION` remains admin-tunable via `config_settings`.

## ADR-005: Campus-NAT-Safe Sliding-Window Rate Limiting (Phase 9)
- **Spec Requirement (Sections 13, 15, 16):** Enforce `ATTEMPT_RATE_LIMIT_PER_DEVICE` (default `10`/min) and handle 500 students scanning within a 2-minute window for large lecture halls.
- **Decision:** Rate limiting (`src/lib/security/rate-limit.ts`) applies strict per-hashed-device limits (`ATTEMPT_RATE_LIMIT_PER_DEVICE`/min) alongside a campus-NAT-aware per-IP ceiling (`max(limit * 60, 600)`/min) on scan endpoints, backed by Redis sorted sets when `REDIS_URL` is configured with automatic in-memory fallback.
- **Rationale:** On university Wi-Fi, 500 students in Main Auditorium frequently egress behind a single NAT IP. Applying the per-device threshold to IP addresses would trigger mass false-positive 429 lockouts at the start of large GST lectures, whereas pairing strict per-device throttling with a generous NAT-safe IP ceiling stops single-device abuse without hurting legitimate peers.

## ADR-006: Runtime Toggle to Suspend GPS/Wi-Fi Proximity Enforcement (`PROXIMITY_ENFORCEMENT_ENABLED`)
- **Product Owner Decision:** Suspended GPS/Wi-Fi proximity enforcement by default (`PROXIMITY_ENFORCEMENT_ENABLED = false` in `config_settings` / `src/lib/config/defaults.ts`) for the initial pilot phase.
- **Rationale:** The opaque non-URL QR code rotates every 15 seconds and pairs with live face verification and a live checked-in headcount visible to the lecturer, making remote screenshot-sharing infeasible in practice while avoiding indoor GPS drift or unmapped venue Wi-Fi CIDRs blocking legitimate students. All Phase 5 proximity verifiers (`VenueNetworkVerifier`, `CoarseGeolocationVerifier`) remain intact and can be re-enabled instantly via `config_settings` (`PROXIMITY_ENFORCEMENT_ENABLED = true`) whenever Trinity ICT enables venue Wi-Fi VLAN CIDRs.

## ADR-007: Silent Capture of Unregistered Class Attendees (`ALLOW_UNREGISTERED_ATTENDANCE`)
- **Product Owner Decision:** Allow authenticated students who are not yet registered for a course offering to attend class and scan the live QR without blocking or notifying them (`ALLOW_UNREGISTERED_ATTENDANCE = true` by default in `config_settings` / `src/lib/config/defaults.ts`).
- **Implementation:** Unregistered students complete check-in seamlessly and see the normal confirmation screen without any "not registered" message or flag in their client payload. Internally, PostgreSQL stores `'unregistered_attendee'` in `attendance_records.flags` and logs `registered: false` in `audit_log`, allowing lecturers, HODs, and the Registrar to identify unregistered attendees in `GET /api/sessions/[id]/attendance` and database queries—and automatically preserving their attendance history if they subsequently add the course during Add/Drop. Setting `ALLOW_UNREGISTERED_ATTENDANCE = false` restores strict `403 NOT_REGISTERED` blocking.
