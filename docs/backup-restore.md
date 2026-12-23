# PostgreSQL Backup, Restore & Disaster Recovery Runbook

**System:** Trinity University Campus Attendance PWA  
**Spec Reference:** Section 18 (Observability & Operations)  
**Target RPO (Recovery Point Objective):** ≤ 24 hours (daily automated backups; ≤ 5 min if managed PITR is enabled on cloud Postgres)  
**Target RTO (Recovery Time Objective):** ≤ 60 minutes

---

## 1. Automated Verification Drill (Local / CI)

Run the end-to-end logical backup & restore verification drill at any time:

```bash
npm run drill:backup
```

What [`scripts/backup-restore-drill.ts`](../scripts/backup-restore-drill.ts) verifies:
1. Exports all 29 migrated tables in foreign-key-safe topological order into a SHA-256 checksummed snapshot.
2. Verifies checksum integrity before restore.
3. Restores the full dataset into a brand-new isolated database instance after applying migrations `0001`–`0008`.
4. Asserts **100% exact row-count parity** on every single table.
5. Confirms the PostgreSQL immutability trigger (`prevent_audit_log_mutation()`) is active on the restored database and rejects both `UPDATE` and `DELETE` on `audit_log`.

---

## 2. Production PostgreSQL Backup Procedure (`pg_dump`)

For production PostgreSQL 16+ deployments (Docker, VPS, or managed cloud Postgres):

### Daily Encrypted Logical Backup

```bash
#!/usr/bin/env bash
set -euo pipefail

STAMP=$(date -u +"%Y%m%dT%H%M%SZ")
BACKUP_FILE="/var/backups/attendance/trinity_attendance_${STAMP}.dump"

# Custom format (-Fc) supports parallel restore and built-in compression
pg_dump \
  --format=custom \
  --no-owner \
  --no-privileges \
  --file="${BACKUP_FILE}" \
  "${DATABASE_URL}"

# Generate SHA-256 integrity manifest
sha256sum "${BACKUP_FILE}" > "${BACKUP_FILE}.sha256"

# Encrypt before uploading to off-site object storage (e.g., S3 / Cloudflare R2 / Backblaze B2)
gpg --batch --yes --symmetric --cipher-algo AES256 \
  --passphrase-file /etc/attendance/backup-passphrase \
  --output "${BACKUP_FILE}.gpg" \
  "${BACKUP_FILE}"

rm -f "${BACKUP_FILE}"
```

### Retention Policy
- **Daily backups:** retained for **30 days**
- **Weekly backups:** retained for **12 weeks**
- **End-of-semester archive backups:** retained for **7 years** (academic examination eligibility archive)

---

## 3. Production Restore Procedure (`pg_restore`)

1. **Verify checksum & decrypt** the off-site backup archive:
   ```bash
   gpg --batch --yes --decrypt \
     --passphrase-file /etc/attendance/backup-passphrase \
     --output restore.dump \
     trinity_attendance_YYYYMMDDTHHMMSSZ.dump.gpg
   sha256sum -c trinity_attendance_YYYYMMDDTHHMMSSZ.dump.sha256
   ```

2. **Create a clean target database** (never overwrite an active primary without taking a forensic snapshot first):
   ```bash
   createdb attendance_restored
   ```

3. **Restore schema, triggers, and data:**
   ```bash
   pg_restore \
     --clean \
     --if-exists \
     --no-owner \
     --no-privileges \
     --dbname="postgresql://attendance:PASSWORD@HOST:5432/attendance_restored" \
     restore.dump
   ```

4. **Post-Restore Verification Checklist:**
   - [ ] Check row counts on `users`, `registrations`, `class_sessions`, `attendance_records`, and `audit_log`.
   - [ ] Verify `audit_log` trigger protection:
     ```sql
     -- Must FAIL with "audit_log is append-only; UPDATE and DELETE are prohibited"
     DELETE FROM audit_log WHERE id = (SELECT id FROM audit_log LIMIT 1);
     ```
   - [ ] Confirm `/api/health` returns `200 OK` with `database: "ok"`.
   - [ ] Confirm `FACE_TEMPLATE_ENCRYPTION_KEY` in environment matches the key used before backup so enrolled biometric templates decrypt cleanly.

---

## 4. Quarterly Disaster Recovery Drill Cadence

At the start of every semester (and at least once per quarter), the IT Operations Lead must:
1. Pull the latest encrypted off-site backup.
2. Restore it to a staging Postgres instance.
3. Run `npm run drill:backup` and record RTO duration + row-count parity in the operations log.
