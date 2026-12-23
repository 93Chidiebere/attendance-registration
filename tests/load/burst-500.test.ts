import path from "path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getDb, resetDbSingleton } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";
import { importFromPortalAdapter } from "@/lib/portal/importer";
import type { AuthenticatedUser } from "@/lib/auth/types";
import { setRuntimeConfigSetting } from "@/lib/config/service";
import { generateSessionsForDateRange, openClassSession } from "@/lib/sessions/service";
import { issueSessionQrSnapshot } from "@/lib/qr/service";
import { submitAttendanceAttempt, validateScanToken } from "@/lib/attendance/service";
import { computeLatencyStats } from "@/lib/observability/metrics";
import {
  enforceDeviceAndIpRateLimit,
  resetRateLimiters,
} from "@/lib/security/rate-limit";

/**
 * Section 15 Performance & Load Target:
 * 500 students scanning in a 2-minute window for a large lecture hall (e.g. GST101),
 * p95 validate+submit latency < 2,000 ms, zero duplicate attendance records,
 * and strict per-device rate-limit enforcement without blocking campus-NAT peers.
 */
describe("Phase 9 Load Test: 500-Student Lecture Hall Burst", () => {
  const TARGET_STUDENTS = 500;
  const CONCURRENCY_BATCH_SIZE = 25;
  const students: AuthenticatedUser[] = [];
  let lecturer: AuthenticatedUser;
  let hallSessionId: string;
  let openTimeUtc: Date;

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.DATABASE_URL || "pglite://memory";
    process.env.SESSION_SECRET =
      process.env.SESSION_SECRET || "load-test-session-secret-32-chars-minimum-1234";
    process.env.AUTH_PROVIDER = "mock";
    process.env.APP_URL = "http://localhost:3000";

    resetRateLimiters();
    await resetDbSingleton();
    const db = getDb();
    await runMigrations(db);

    // Disable external face verification to benchmark core QR + DB + proximity path deterministically
    await setRuntimeConfigSetting(db, { key: "FACE_VERIFICATION_ENABLED", value: false });

    const adapter = CsvPortalAdapter.fromDirectory(
      path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
    );
    await importFromPortalAdapter(db, adapter, { actorId: null, ip: "127.0.0.1" });

    // Locate GST101 offering & lecturer (Main Auditorium large lecture)
    const offeringRes = await db.query<{
      offering_id: string;
      lecturer_id: string;
      matric_or_staff_no: string;
      email: string;
      name: string;
    }>(
      `SELECT co.id AS offering_id,
              u.id AS lecturer_id,
              u.matric_or_staff_no,
              u.email,
              u.name
         FROM course_offerings co
         JOIN courses c ON c.id = co.course_id
         JOIN offering_lecturers ol ON ol.offering_id = co.id
         JOIN users u ON u.id = ol.lecturer_id
        WHERE c.code = 'GST101'
        LIMIT 1`,
    );
    const offering = offeringRes.rows[0]!;
    lecturer = {
      id: offering.lecturer_id,
      matricOrStaffNo: offering.matric_or_staff_no,
      email: offering.email,
      name: offering.name,
      role: "lecturer",
      status: "active",
      level: null,
      portalRef: null,
    };

    // Seed 500 distinct students registered in GST101
    await db.transaction(async (tx) => {
      for (let i = 1; i <= TARGET_STUDENTS; i += 1) {
        const padded = String(i).padStart(4, "0");
        const matric = `TU/2026/LOAD/${padded}`;
        const email = `load.student.${padded}@student.trinityuniversity.edu.ng`;
        const name = `Load Test Student ${padded}`;

        const uRes = await tx.query<{ id: string }>(
          `INSERT INTO users (matric_or_staff_no, email, name, role, status, level)
           VALUES ($1, $2, $3, 'student', 'active', 100)
           RETURNING id`,
          [matric, email, name],
        );
        const studentId = uRes.rows[0]!.id;

        await tx.query(
          `INSERT INTO registrations (student_id, offering_id, status)
           VALUES ($1, $2, 'registered')
           ON CONFLICT (student_id, offering_id) DO NOTHING`,
          [studentId, offering.offering_id],
        );

        students.push({
          id: studentId,
          matricOrStaffNo: matric,
          email,
          name,
          role: "student",
          status: "active",
          level: 100,
          portalRef: null,
        });
      }
    });

    await generateSessionsForDateRange(db, {
      fromDate: "2026-10-05",
      toDate: "2026-10-09",
    });

    const sessRes = await db.query<{ id: string; scheduled_start: string | Date }>(
      `SELECT cs.id, cs.scheduled_start
         FROM class_sessions cs
        WHERE cs.offering_id = $1
        ORDER BY cs.scheduled_start ASC
        LIMIT 1`,
      [offering.offering_id],
    );
    hallSessionId = sessRes.rows[0]!.id;
    openTimeUtc = new Date(sessRes.rows[0]!.scheduled_start);

    await openClassSession(db, {
      sessionId: hallSessionId,
      actor: lecturer,
      ip: "10.20.1.5",
      now: openTimeUtc,
    });
  }, 60_000);

  afterAll(async () => {
    await resetDbSingleton();
  });

  it("handles 500 concurrent/batched student scans under p95 < 2000 ms with 0 duplicates", async () => {
    const db = getDb();
    const sharedCampusWifiNatIp = "10.20.1.50";
    const latenciesMs: number[] = [];
    let successCount = 0;

    const burstStartMs = performance.now();

    for (let offset = 0; offset < students.length; offset += CONCURRENCY_BATCH_SIZE) {
      const batch = students.slice(offset, offset + CONCURRENCY_BATCH_SIZE);
      // Advance clock slightly per batch (2 seconds per batch = 40 seconds across 20 batches)
      const batchNow = new Date(openTimeUtc.getTime() + (offset / CONCURRENCY_BATCH_SIZE) * 2_000);

      // Issue live rotating QR token for this batch's 15s bucket
      const qr = await issueSessionQrSnapshot(db, {
        sessionId: hallSessionId,
        user: lecturer,
        nowMs: batchNow.getTime(),
      });

      await Promise.all(
        batch.map(async (student, idx) => {
          const deviceId = `load-phone-${offset + idx + 1}`;
          const t0 = performance.now();

          // Rate limiter check on shared campus Wi-Fi NAT IP must allow every distinct student phone
          const rl = await enforceDeviceAndIpRateLimit({
            endpoint: "scan_validate",
            rawDeviceId: deviceId,
            ip: sharedCampusWifiNatIp,
            perDeviceLimit: 10,
          });
          expect(rl.allowed).toBe(true);

          const validated = await validateScanToken(db, {
            token: qr.token,
            student,
            rawDeviceId: deviceId,
            ip: sharedCampusWifiNatIp,
            now: batchNow,
          });
          expect(validated.ticketId).toBeTruthy();

          const submitted = await submitAttendanceAttempt(db, {
            ticketId: validated.ticketId!,
            student,
            rawDeviceId: deviceId,
            ip: sharedCampusWifiNatIp,
            userAgent: "TrinityLoadAgent/1.0",
            idempotencyKey: `load-idem-${student.id}`,
            proximity: {
              locationStatus: "granted",
              lat: 6.5123,
              lng: 3.3771,
              accuracyM: 20,
            },
            now: new Date(batchNow.getTime() + 500),
          });

          const elapsedMs = performance.now() - t0;
          latenciesMs.push(elapsedMs);

          expect(submitted.idempotent).toBe(false);
          expect(["present", "late"]).toContain(submitted.record.status);
          successCount += 1;
        }),
      );
    }

    const totalBurstMs = Math.round(performance.now() - burstStartMs);
    const stats = computeLatencyStats(latenciesMs);

    // Log benchmark telemetry cleanly for Phase 9 verification output
    console.log(
      `[500-Student Burst] count=${successCount}, totalBurstMs=${totalBurstMs}ms, p50=${stats.p50Ms}ms, p95=${stats.p95Ms}ms, max=${stats.maxMs}ms`,
    );

    expect(successCount).toBe(TARGET_STUDENTS);
    expect(stats.p95Ms).toBeLessThan(2000);
    expect(totalBurstMs).toBeLessThan(120_000);

    // Assert zero duplicate attendance records in PostgreSQL
    const countRes = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
         FROM attendance_records
        WHERE class_session_id = $1`,
      [hallSessionId],
    );
    expect(Number(countRes.rows[0]!.count)).toBe(TARGET_STUDENTS);

    // Assert per-device abuse is still immediately blocked at 11th request
    const abuserDevice = "load-abuser-device-999";
    for (let i = 0; i < 10; i += 1) {
      const ok = await enforceDeviceAndIpRateLimit({
        endpoint: "scan_validate",
        rawDeviceId: abuserDevice,
        ip: sharedCampusWifiNatIp,
        perDeviceLimit: 10,
      });
      expect(ok.allowed).toBe(true);
    }
    const blocked = await enforceDeviceAndIpRateLimit({
      endpoint: "scan_validate",
      rawDeviceId: abuserDevice,
      ip: sharedCampusWifiNatIp,
      perDeviceLimit: 10,
    });
    expect(blocked.allowed).toBe(false);
  }, 120_000);
});
