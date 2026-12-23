import type { DatabaseClient } from "@/lib/db/client";
import type { AuthenticatedUser } from "@/lib/auth/types";
import { getRuntimeConfig } from "@/lib/config/service";
import { getInstitutionBranding } from "@/lib/env";
import { writeAuditLog } from "@/lib/audit/logger";
import { getStudentEligibilityReport } from "@/lib/reports/service";
import { getEmailProvider } from "@/lib/notifications/providers";
import type { EmailProvider } from "@/lib/notifications/types";

export interface NotificationItem {
  id: string;
  channel: string;
  type: string;
  payload: Record<string, unknown>;
  sent_at: string;
  read_at: string | null;
}

export async function listUserNotifications(
  db: DatabaseClient,
  userId: string,
  limit = 30,
): Promise<NotificationItem[]> {
  const res = await db.query<NotificationItem>(
    `SELECT id, channel, type, payload, sent_at::text AS sent_at, read_at::text AS read_at
       FROM notifications
      WHERE user_id = $1 AND channel = 'in_app'
      ORDER BY sent_at DESC
      LIMIT $2`,
    [userId, limit],
  );
  return res.rows;
}

export async function markNotificationRead(
  db: DatabaseClient,
  notificationId: string,
  userId: string,
): Promise<boolean> {
  const res = await db.query<{ id: string }>(
    `UPDATE notifications
        SET read_at = NOW()
      WHERE id = $1 AND user_id = $2
      RETURNING id`,
    [notificationId, userId],
  );
  return res.rows.length > 0;
}

/**
 * Early-warning notification sweep (Section 18):
 * Finds students whose attendance % in held sessions (cancelled excluded) drops below
 * EARLY_WARNING_THRESHOLD_PCT, and dispatches deduplicated in-app + email notices.
 */
export async function runEarlyWarningSweep(
  db: DatabaseClient,
  params: {
    actor: AuthenticatedUser;
    ip: string;
    departmentId?: string;
    minHeldSessions?: number;
    emailProvider?: EmailProvider;
    now?: Date;
  },
): Promise<{
  evaluatedRows: number;
  atRiskCount: number;
  noticesSent: number;
  skippedDuplicates: number;
}> {
  const now = params.now ?? new Date();
  const cfg = await getRuntimeConfig(db);
  const brand = getInstitutionBranding();
  const emailProvider = params.emailProvider ?? getEmailProvider();
  const minHeld = params.minHeldSessions ?? cfg.EARLY_WARNING_MIN_HELD_SESSIONS;

  const report = await getStudentEligibilityReport(db, params.actor, {
    departmentId: params.departmentId,
  });

  const atRiskRows = report.rows.filter(
    (r) => r.heldSessions >= minHeld && r.attendancePct < cfg.EARLY_WARNING_THRESHOLD_PCT,
  );

  let noticesSent = 0;
  let skippedDuplicates = 0;
  const dedupeCutoff = new Date(now.getTime() - 7 * 86_400_000).toISOString();

  for (const row of atRiskRows) {
    // Deduplicate: do not resend an early-warning notice for the same (student, offering) within 7 days
    const existing = await db.query<{ id: string }>(
      `SELECT id FROM notifications
        WHERE user_id = $1
          AND type = 'attendance.early_warning'
          AND channel = 'in_app'
          AND payload->>'offeringId' = $2
          AND sent_at >= $3
        LIMIT 1`,
      [row.studentId, row.offeringId, dedupeCutoff],
    );
    if (existing.rows.length > 0) {
      skippedDuplicates++;
      continue;
    }

    const payload = {
      offeringId: row.offeringId,
      courseCode: row.courseCode,
      courseTitle: row.courseTitle,
      attendancePct: row.attendancePct,
      heldSessions: row.heldSessions,
      attendedCount: row.attendedCount,
      eligibilityThresholdPct: cfg.ELIGIBILITY_THRESHOLD_PCT,
      earlyWarningThresholdPct: cfg.EARLY_WARNING_THRESHOLD_PCT,
    };

    await db.query(
      `INSERT INTO notifications (user_id, channel, type, payload, sent_at)
       VALUES ($1, 'in_app', 'attendance.early_warning', $2::jsonb, $3)`,
      [row.studentId, JSON.stringify(payload), now.toISOString()],
    );

    const emailRes = await emailProvider.sendEmail({
      to: row.studentEmail,
      subject: `[${brand.shortName}] Attendance Early Warning: ${row.courseCode} (${row.attendancePct}%)`,
      text: `Dear ${row.studentName} (${row.matricNo}), your attendance in ${row.courseCode} (${row.courseTitle}) is currently ${row.attendancePct}% (${row.attendedCount}/${row.heldSessions} held classes), which is below the ${cfg.EARLY_WARNING_THRESHOLD_PCT}% early-warning mark. Exam eligibility requires at least ${cfg.ELIGIBILITY_THRESHOLD_PCT}%.`,
    });

    await db.query(
      `INSERT INTO notifications (user_id, channel, type, payload, sent_at)
       VALUES ($1, 'email', 'attendance.early_warning', $2::jsonb, $3)`,
      [
        row.studentId,
        JSON.stringify({ ...payload, emailMessageId: emailRes.messageId, delivered: emailRes.delivered }),
        now.toISOString(),
      ],
    );

    noticesSent++;
  }

  await writeAuditLog(db, {
    actorId: params.actor.id,
    action: "notifications.early_warning_sweep",
    entityType: "notification_batch",
    entityId: now.toISOString(),
    after: {
      evaluatedRows: report.rows.length,
      atRiskCount: atRiskRows.length,
      noticesSent,
      skippedDuplicates,
      thresholdPct: cfg.EARLY_WARNING_THRESHOLD_PCT,
    },
    ip: params.ip,
  });

  return {
    evaluatedRows: report.rows.length,
    atRiskCount: atRiskRows.length,
    noticesSent,
    skippedDuplicates,
  };
}
