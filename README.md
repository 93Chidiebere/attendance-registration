# Campus Attendance PWA (Trinity University Pilot)

Production-minded Progressive Web App for campus lecture attendance and lecturer accountability, configured for **Trinity University, Yaba, Lagos** (*"Building on the Rock"*).

## Stack (Phase 0 Foundation)
- **App & API:** TypeScript, Next.js (App Router), Tailwind CSS, Zod validation, Pino structured logging with sensitive-field redaction
- **Database:** PostgreSQL (`pg`) with SQL migrations and database-enforced append-only `audit_log` triggers (optional `pglite://` embedded PostgreSQL mode for zero-config local/unit testing)
- **Cache / Ephemeral State:** Redis (`ioredis`, used heavily from Phase 3+)
- **Auth:** Swappable `AuthAdapter` interface with Mock SSO provider for development (`httpOnly` signed session cookie + double-submit CSRF protection)
- **PWA:** Dynamically configured `/manifest.webmanifest`, static-shell service worker (`/sw.js`, no offline attendance writes in v1), and clear offline banner

## Quick Start

### 1. Environment
Copy `.env.example` to `.env.local` and adjust values as needed:
```bash
cp .env.example .env.local
```
- With Docker running (`docker compose up -d`), use the PostgreSQL & Redis URLs in `.env.example`.
- Without Docker, set `DATABASE_URL=pglite://.data/pglite` and leave `REDIS_URL=` blank for zero-config local development using embedded PostgreSQL.

### 2. Install, Migrate & Run
```bash
npm install
npm run db:migrate
npm run dev
```

### 3. Verify Quality Gates
```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Documentation
- [Architecture & Product Decisions](docs/decisions.md)
