import type { DatabaseClient } from "@/lib/db/client";

export interface LatencyStats {
  count: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface ProcessObservabilitySnapshot {
  startedAt: string;
  uptimeSec: number;
  latency: {
    scanValidate: LatencyStats;
    scanSubmit: LatencyStats;
  };
  counters: {
    validateOk: number;
    validateRejected: number;
    submitOk: number;
    submitIdempotent: number;
    submitRejected: number;
    rateLimitBlocked: number;
    serverErrors: number;
  };
  rejectionReasons: Record<string, number>;
  errorAlert: {
    windowSize: number;
    recentErrorCount: number;
    errorRatePct: number;
    thresholdPct: number;
    alertActive: boolean;
  };
}

export interface VenueFailureRateMetric {
  venueId: string;
  venueName: string;
  building: string | null;
  totalRecords: number;
  cleanRecords: number;
  pendingReviewRecords: number;
  rejectedRecords: number;
  lowProximityRecords: number;
  flaggedRatePct: number;
}

export interface OperationalMetricsSnapshot {
  generatedAt: string;
  process: ProcessObservabilitySnapshot;
  database: {
    attendanceLast24h: {
      total: number;
      present: number;
      late: number;
      pendingReview: number;
      rejected: number;
      excused: number;
    };
    attendanceAllTime: {
      total: number;
      highConfidence: number;
      mediumConfidence: number;
      lowConfidence: number;
    };
    faceVerification: {
      scoredCount: number;
      avgScore: number | null;
      minScore: number | null;
      maxScore: number | null;
      livenessFailedCount: number;
    };
    securityEvents24h: {
      rateLimitedCount: number;
    };
    venueFailureRates: VenueFailureRateMetric[];
  };
}

const MAX_LATENCY_SAMPLES = 1000;
const ERROR_WINDOW_SIZE = 100;
const ERROR_ALERT_MIN_SAMPLES = 10;
const ERROR_ALERT_THRESHOLD_PCT = 10;

interface InternalMetricsState {
  startedAtMs: number;
  validateLatencies: number[];
  submitLatencies: number[];
  recentOutcomeIsServerError: boolean[];
  counters: {
    validateOk: number;
    validateRejected: number;
    submitOk: number;
    submitIdempotent: number;
    submitRejected: number;
    rateLimitBlocked: number;
    serverErrors: number;
  };
  rejectionReasons: Record<string, number>;
}

const globalForMetrics = globalThis as unknown as {
  __attendanceMetrics?: InternalMetricsState;
};

function createInitialState(): InternalMetricsState {
  return {
    startedAtMs: Date.now(),
    validateLatencies: [],
    submitLatencies: [],
    recentOutcomeIsServerError: [],
    counters: {
      validateOk: 0,
      validateRejected: 0,
      submitOk: 0,
      submitIdempotent: 0,
      submitRejected: 0,
      rateLimitBlocked: 0,
      serverErrors: 0,
    },
    rejectionReasons: {},
  };
}

function getState(): InternalMetricsState {
  if (!globalForMetrics.__attendanceMetrics) {
    globalForMetrics.__attendanceMetrics = createInitialState();
  }
  return globalForMetrics.__attendanceMetrics;
}

export function resetObservabilityMetrics(): void {
  globalForMetrics.__attendanceMetrics = createInitialState();
}

function pushSample(arr: number[], value: number): void {
  if (!Number.isFinite(value) || value < 0) return;
  arr.push(value);
  if (arr.length > MAX_LATENCY_SAMPLES) {
    arr.shift();
  }
}

function pushOutcome(isServerError: boolean): void {
  const s = getState();
  s.recentOutcomeIsServerError.push(isServerError);
  if (s.recentOutcomeIsServerError.length > ERROR_WINDOW_SIZE) {
    s.recentOutcomeIsServerError.shift();
  }
}

export function computeLatencyStats(samples: number[]): LatencyStats {
  if (samples.length === 0) {
    return { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p50Idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.5));
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);

  return {
    count: sorted.length,
    avgMs: Math.round((sum / sorted.length) * 10) / 10,
    p50Ms: Math.round(sorted[p50Idx]! * 10) / 10,
    p95Ms: Math.round(sorted[p95Idx]! * 10) / 10,
    maxMs: Math.round(sorted[sorted.length - 1]! * 10) / 10,
  };
}

export function recordScanValidateMetric(params: {
  durationMs: number;
  ok: boolean;
  reason?: string;
  serverError?: boolean;
}): void {
  const s = getState();
  pushSample(s.validateLatencies, params.durationMs);
  pushOutcome(Boolean(params.serverError));

  if (params.ok) {
    s.counters.validateOk += 1;
  } else {
    s.counters.validateRejected += 1;
    if (params.serverError) {
      s.counters.serverErrors += 1;
    }
    const code = params.reason ?? "UNKNOWN";
    s.rejectionReasons[code] = (s.rejectionReasons[code] ?? 0) + 1;
  }
}

export function recordScanSubmitMetric(params: {
  durationMs: number;
  ok: boolean;
  idempotent?: boolean;
  reason?: string;
  serverError?: boolean;
}): void {
  const s = getState();
  pushSample(s.submitLatencies, params.durationMs);
  pushOutcome(Boolean(params.serverError));

  if (params.ok) {
    if (params.idempotent) {
      s.counters.submitIdempotent += 1;
    } else {
      s.counters.submitOk += 1;
    }
  } else {
    s.counters.submitRejected += 1;
    if (params.serverError) {
      s.counters.serverErrors += 1;
    }
    const code = params.reason ?? "UNKNOWN";
    s.rejectionReasons[code] = (s.rejectionReasons[code] ?? 0) + 1;
  }
}

export function recordRateLimitHit(endpoint: string): void {
  const s = getState();
  s.counters.rateLimitBlocked += 1;
  const key = `RATE_LIMITED:${endpoint}`;
  s.rejectionReasons[key] = (s.rejectionReasons[key] ?? 0) + 1;
}

export function getProcessObservabilitySnapshot(nowMs = Date.now()): ProcessObservabilitySnapshot {
  const s = getState();
  const windowSize = s.recentOutcomeIsServerError.length;
  const recentErrorCount = s.recentOutcomeIsServerError.filter(Boolean).length;
  const errorRatePct =
    windowSize === 0 ? 0 : Math.round((recentErrorCount / windowSize) * 1000) / 10;
  const alertActive =
    windowSize >= ERROR_ALERT_MIN_SAMPLES && errorRatePct >= ERROR_ALERT_THRESHOLD_PCT;

  return {
    startedAt: new Date(s.startedAtMs).toISOString(),
    uptimeSec: Math.max(0, Math.floor((nowMs - s.startedAtMs) / 1000)),
    latency: {
      scanValidate: computeLatencyStats(s.validateLatencies),
      scanSubmit: computeLatencyStats(s.submitLatencies),
    },
    counters: { ...s.counters },
    rejectionReasons: { ...s.rejectionReasons },
    errorAlert: {
      windowSize,
      recentErrorCount,
      errorRatePct,
      thresholdPct: ERROR_ALERT_THRESHOLD_PCT,
      alertActive,
    },
  };
}

/**
 * Combined live process + persistent PostgreSQL operational telemetry (Section 18).
 */
export async function getOperationalMetrics(
  db: DatabaseClient,
): Promise<OperationalMetricsSnapshot> {
  const [last24hRes, allTimeRes, faceRes, secRes, venueRes] = await Promise.all([
    db.query<{
      total: string;
      present: string;
      late: string;
      pending_review: string;
      rejected: string;
      excused: string;
    }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE status = 'present')::text AS present,
         COUNT(*) FILTER (WHERE status = 'late')::text AS late,
         COUNT(*) FILTER (WHERE status = 'pending_review')::text AS pending_review,
         COUNT(*) FILTER (WHERE status = 'rejected')::text AS rejected,
         COUNT(*) FILTER (WHERE status = 'excused')::text AS excused
       FROM attendance_records
       WHERE checked_in_at >= NOW() - INTERVAL '24 hours'`,
    ),
    db.query<{
      total: string;
      high_conf: string;
      medium_conf: string;
      low_conf: string;
    }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE proximity_confidence = 'high')::text AS high_conf,
         COUNT(*) FILTER (WHERE proximity_confidence = 'medium')::text AS medium_conf,
         COUNT(*) FILTER (WHERE proximity_confidence = 'low')::text AS low_conf
       FROM attendance_records`,
    ),
    db.query<{
      scored_count: string;
      avg_score: string | null;
      min_score: string | null;
      max_score: string | null;
      liveness_failed: string;
    }>(
      `SELECT
         COUNT(face_score)::text AS scored_count,
         ROUND(AVG(face_score)::numeric, 4)::text AS avg_score,
         MIN(face_score)::text AS min_score,
         MAX(face_score)::text AS max_score,
         COUNT(*) FILTER (WHERE liveness_passed = FALSE)::text AS liveness_failed
       FROM attendance_records`,
    ),
    db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
         FROM audit_log
        WHERE action = 'security.rate_limited'
          AND at >= NOW() - INTERVAL '24 hours'`,
    ),
    db.query<{
      venue_id: string;
      venue_name: string;
      building: string | null;
      total_records: string;
      clean_records: string;
      pending_review_records: string;
      rejected_records: string;
      low_proximity_records: string;
    }>(
      `SELECT
         v.id AS venue_id,
         v.name AS venue_name,
         v.building,
         COUNT(ar.id)::text AS total_records,
         COUNT(ar.id) FILTER (WHERE ar.status IN ('present', 'late', 'excused'))::text AS clean_records,
         COUNT(ar.id) FILTER (WHERE ar.status = 'pending_review')::text AS pending_review_records,
         COUNT(ar.id) FILTER (WHERE ar.status = 'rejected')::text AS rejected_records,
         COUNT(ar.id) FILTER (WHERE ar.proximity_confidence = 'low')::text AS low_proximity_records
       FROM venues v
       LEFT JOIN class_sessions cs ON cs.venue_id = v.id
       LEFT JOIN attendance_records ar ON ar.class_session_id = cs.id
       GROUP BY v.id, v.name, v.building
       ORDER BY COUNT(ar.id) FILTER (WHERE ar.status IN ('pending_review', 'rejected')) DESC, v.name ASC`,
    ),
  ]);

  const l24 = last24hRes.rows[0];
  const all = allTimeRes.rows[0];
  const face = faceRes.rows[0];

  const venueFailureRates: VenueFailureRateMetric[] = venueRes.rows.map((r) => {
    const total = Number(r.total_records);
    const pending = Number(r.pending_review_records);
    const rejected = Number(r.rejected_records);
    const flaggedRatePct =
      total === 0 ? 0 : Math.round(((pending + rejected) / total) * 1000) / 10;
    return {
      venueId: r.venue_id,
      venueName: r.venue_name,
      building: r.building,
      totalRecords: total,
      cleanRecords: Number(r.clean_records),
      pendingReviewRecords: pending,
      rejectedRecords: rejected,
      lowProximityRecords: Number(r.low_proximity_records),
      flaggedRatePct,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    process: getProcessObservabilitySnapshot(),
    database: {
      attendanceLast24h: {
        total: Number(l24?.total ?? 0),
        present: Number(l24?.present ?? 0),
        late: Number(l24?.late ?? 0),
        pendingReview: Number(l24?.pending_review ?? 0),
        rejected: Number(l24?.rejected ?? 0),
        excused: Number(l24?.excused ?? 0),
      },
      attendanceAllTime: {
        total: Number(all?.total ?? 0),
        highConfidence: Number(all?.high_conf ?? 0),
        mediumConfidence: Number(all?.medium_conf ?? 0),
        lowConfidence: Number(all?.low_conf ?? 0),
      },
      faceVerification: {
        scoredCount: Number(face?.scored_count ?? 0),
        avgScore: face?.avg_score !== null && face?.avg_score !== undefined ? Number(face.avg_score) : null,
        minScore: face?.min_score !== null && face?.min_score !== undefined ? Number(face.min_score) : null,
        maxScore: face?.max_score !== null && face?.max_score !== undefined ? Number(face.max_score) : null,
        livenessFailedCount: Number(face?.liveness_failed ?? 0),
      },
      securityEvents24h: {
        rateLimitedCount: Number(secRes.rows[0]?.count ?? 0),
      },
      venueFailureRates,
    },
  };
}
