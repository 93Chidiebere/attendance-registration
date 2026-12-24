import path from "path";
import { createDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";
import { importFromPortalAdapter } from "@/lib/portal/importer";
import type { AuthenticatedUser, UserRole } from "@/lib/auth/types";
import {
  closeClassSession,
  generateSessionsForDateRange,
  openClassSession,
} from "@/lib/sessions/service";
import { issueSessionQrSnapshot } from "@/lib/qr/service";
import { submitAttendanceAttempt, validateScanToken } from "@/lib/attendance/service";
import { recordFaceConsent } from "@/lib/face/service";
import { decideReviewRecord } from "@/lib/review/service";
import { requestManualOverride } from "@/lib/governance/service";
import {
  getLecturerAccountabilityReport,
  getStudentEligibilityReport,
} from "@/lib/reports/service";
import { runEarlyWarningSweep } from "@/lib/notifications/service";
import { evaluatePilotReadiness } from "@/lib/ops/readiness";

/**
 * Phase 10 Automated Pilot Department Dry-Run (Section 19).
 * Executes a full Trinity University department teaching day end-to-end on an isolated DB:
 *   Migrations -> Portal Import -> Session Generation -> Open -> Rotating QR ->
 *   NDPA Consent/Opt-Out -> Student Scan -> Review Queue Approval -> Individual Override ->
 *   Session Close -> Early-Warning Sweep -> Reports Reconciliation -> Readiness Check.
 */
async function main() {
  const startedAt = Date.now();
  const db = createDb("pglite://memory");
  const steps: Array<{ step: string; status: "PASS" | "FAIL"; detail: string }> = [];

  async function loadUser(idNo: string): Promise<AuthenticatedUser> {
    const res = await db.query<{
      id: string;
      matric_or_staff_no: string;
      email: string;
      name: string;
      role: UserRole;
      status: "active" | "inactive" | "suspended";
      level: number | null;
      portal_ref: string | null;
    }>("SELECT * FROM users WHERE matric_or_staff_no = $1", [idNo]);
    const r = res.rows[0]!;
    return {
      id: r.id,
      matricOrStaffNo: r.matric_or_staff_no,
      email: r.email,
      name: r.name,
      role: r.role,
      status: r.status,
      level: r.level,
      portalRef: r.portal_ref,
    };
  }

  try {
    console.log("=== Trinity University Attendance PWA — Phase 10 Pilot Dry-Run ===");

    // 1. Migrations
    const mig = await runMigrations(db);
    steps.push({
      step: "1. PostgreSQL Migrations",
      status: mig.applied.length >= 8 ? "PASS" : "FAIL",
      detail: `Applied ${mig.applied.length} migrations`,
    });

    // 2. Portal Import (220 students, 5 depts, 6 venues, 11 slots)
    const adapter = CsvPortalAdapter.fromDirectory(
      path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
    );
    const importSummary = await importFromPortalAdapter(db, adapter, {
      actorId: null,
      ip: "127.0.0.1",
    });
    steps.push({
      step: "2. Trinity Pilot Dataset Import",
      status:
        importSummary.studentsUpserted >= 220 && importSummary.venuesUpserted >= 6
          ? "PASS"
          : "FAIL",
      detail: `${importSummary.studentsUpserted} students, ${importSummary.coursesUpserted} courses, ${importSummary.venuesUpserted} venues, ${importSummary.slotsUpserted} slots`,
    });

    const admin = await loadUser("TU/STAFF/REG/001");
    const lecturer = await loadUser("TU/STAFF/CSC/014");
    const student1 = await loadUser("TU/2023/CSC/0042");

    // Find two more CSC301 students for opt-out + manual override checks
    const othersRes = await db.query<{ matric_or_staff_no: string }>(
      `SELECT u.matric_or_staff_no
         FROM registrations r
         JOIN users u ON u.id = r.student_id
         JOIN course_offerings co ON co.id = r.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE c.code = 'CSC301' AND u.matric_or_staff_no <> 'TU/2023/CSC/0042'
        ORDER BY u.matric_or_staff_no ASC
        LIMIT 2`,
    );
    const student2 = await loadUser(othersRes.rows[0]!.matric_or_staff_no);
    const student3 = await loadUser(othersRes.rows[1]!.matric_or_staff_no);

    // 3. Generate Sessions
    const gen = await generateSessionsForDateRange(db, {
      fromDate: "2026-10-05",
      toDate: "2026-10-09",
    });
    steps.push({
      step: "3. Timetable Session Generation",
      status: gen.createdCount > 0 ? "PASS" : "FAIL",
      detail: `Generated ${gen.createdCount} class sessions`,
    });

    const sessRes = await db.query<{ id: string; scheduled_start: string | Date }>(
      `SELECT cs.id, cs.scheduled_start
         FROM class_sessions cs
         JOIN course_offerings co ON co.id = cs.offering_id
         JOIN courses c ON c.id = co.course_id
        WHERE c.code = 'CSC301'
        ORDER BY cs.scheduled_start ASC
        LIMIT 1`,
    );
    const sessionId = sessRes.rows[0]!.id;
    const openAt = new Date(sessRes.rows[0]!.scheduled_start);

    // 4. Lecturer Opens Session & Projects Rotating QR
    await openClassSession(db, {
      sessionId,
      actor: lecturer,
      ip: "10.20.3.10",
      now: openAt,
    });
    const qr = await issueSessionQrSnapshot(db, {
      sessionId,
      user: lecturer,
      nowMs: openAt.getTime(),
    });
    steps.push({
      step: "4. Open Session & Opaque Rotating QR",
      status: qr.token.startsWith("TU1.") ? "PASS" : "FAIL",
      detail: `Token issued (bucket=${qr.bucket}, ttl=${qr.ttlSeconds}s)`,
    });

    // 5. NDPA Non-Biometric Supervised Opt-Out & Student Scan
    await recordFaceConsent(db, {
      user: student1,
      mode: "non_biometric_alternative",
      ip: "10.20.3.41",
      now: openAt,
    });
    await recordFaceConsent(db, {
      user: student2,
      mode: "non_biometric_alternative",
      ip: "10.20.3.42",
      now: openAt,
    });

    const val1 = await validateScanToken(db, {
      token: qr.token,
      student: student1,
      rawDeviceId: "dryrun-phone-stu1",
      ip: "10.20.3.41",
      now: new Date(openAt.getTime() + 1000),
    });
    const sub1 = await submitAttendanceAttempt(db, {
      ticketId: val1.ticketId!,
      student: student1,
      rawDeviceId: "dryrun-phone-stu1",
      ip: "10.20.3.41",
      userAgent: "DryRunPhone/1.0",
      idempotencyKey: "dryrun-idem-1",
      now: new Date(openAt.getTime() + 2000),
    });
    steps.push({
      step: "5. Student QR Validate & Submit",
      status: sub1.record.status === "pending_review" ? "PASS" : "FAIL",
      detail: `Student 1 checked in (${sub1.record.status}, flags=${sub1.record.flags.join(",")})`,
    });

    // 6. Lecturer Review Queue Approval
    await decideReviewRecord(db, {
      recordId: sub1.record.id,
      decision: "present",
      note: "Physically confirmed in class during dry-run",
      actor: lecturer,
      ip: "10.20.3.10",
    });
    steps.push({
      step: "6. Review Queue Approval",
      status: "PASS",
      detail: `Record ${sub1.record.id.slice(0, 8)} promoted to PRESENT`,
    });

    // 7. Individual Manual Override (dead_battery)
    const ov = await requestManualOverride(db, {
      sessionId,
      studentIdOrMatric: student3.matricOrStaffNo,
      reasonCode: "dead_battery",
      note: "Phone battery died before scan",
      actor: lecturer,
      ip: "10.20.3.10",
      now: new Date(openAt.getTime() + 5 * 60_000),
    });
    steps.push({
      step: "7. Individual Manual Override",
      status: ov.aboveCap === false ? "PASS" : "FAIL",
      detail: `Override applied for ${student3.matricOrStaffNo} (cap respected: ${ov.usedInSemester}/${ov.cap})`,
    });

    // 8. Close Session with Topic Note
    await closeClassSession(db, {
      sessionId,
      note: "Week 1 — Processes, Threads & Concurrency",
      actor: lecturer,
      ip: "10.20.3.10",
      now: new Date(openAt.getTime() + 55 * 60_000),
    });
    steps.push({
      step: "8. Close Session",
      status: "PASS",
      detail: "Closed cleanly with lecture topic note",
    });

    // 9. Reports & Early-Warning Sweep
    const [elig, acct, warn] = await Promise.all([
      getStudentEligibilityReport(db, admin),
      getLecturerAccountabilityReport(db, admin),
      runEarlyWarningSweep(db, {
        actor: admin,
        ip: "127.0.0.1",
        minHeldSessions: 1,
      }),
    ]);
    steps.push({
      step: "9. Analytics, CSV Eligibility & Early-Warning",
      status: elig.rows.length > 0 && acct.length > 0 ? "PASS" : "FAIL",
      detail: `${elig.rows.length} eligibility rows, ${acct.length} accountability rows, ${warn.noticesSent} early-warning notices sent`,
    });

    // 10. Pre-Flight Readiness & Audit Log Count
    const readiness = await evaluatePilotReadiness(db);
    const auditRes = await db.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM audit_log`);
    const failedReadiness = readiness.checks.filter((c) => c.status === "fail");
    steps.push({
      step: "10. Pre-Flight Readiness & Audit Trail",
      status: failedReadiness.length === 0 && Number(auditRes.rows[0]?.c ?? 0) > 0 ? "PASS" : "FAIL",
      detail: `${readiness.summary.passed} pass, ${readiness.summary.warnings} warn, ${readiness.summary.failed} fail; ${auditRes.rows[0]?.c} immutable audit entries`,
    });

    // Print Summary Table
    console.log("");
    for (const s of steps) {
      console.log(`[${s.status}] ${s.step} — ${s.detail}`);
    }
    const anyFailed = steps.some((s) => s.status === "FAIL");
    console.log("");
    console.log(
      `Dry-run completed in ${Date.now() - startedAt} ms — OVERALL: ${anyFailed ? "FAIL" : "PASS"}`,
    );
    if (anyFailed) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error("Pilot dry-run crashed:", err);
  process.exit(1);
});
