import { NextResponse } from "next/server";
import { getRedis } from "@/lib/redis";
import { hashDeviceId } from "@/lib/attendance/rules";

export interface RateLimitCheckOptions {
  /** Logical namespace, e.g. "scan_validate:device" */
  key: string;
  /** Maximum requests allowed within windowMs */
  limit: number;
  /** Sliding window size in milliseconds (default 60_000) */
  windowMs?: number;
  /** Injectable current timestamp (ms) for deterministic unit testing */
  nowMs?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
  resetAtMs: number;
  backend: "redis" | "memory";
}

const DEFAULT_WINDOW_MS = 60_000;

interface MemoryWindowEntry {
  timestamps: number[];
}

const globalForRateLimit = globalThis as unknown as {
  __attendanceRlStore?: Map<string, MemoryWindowEntry>;
  __attendanceRlEpoch?: number;
};

function getMemoryStore(): Map<string, MemoryWindowEntry> {
  if (!globalForRateLimit.__attendanceRlStore) {
    globalForRateLimit.__attendanceRlStore = new Map();
  }
  return globalForRateLimit.__attendanceRlStore;
}

function getEpoch(): number {
  if (globalForRateLimit.__attendanceRlEpoch === undefined) {
    globalForRateLimit.__attendanceRlEpoch = 1;
  }
  return globalForRateLimit.__attendanceRlEpoch;
}

/**
 * Reset rate-limit buckets (used by unit/integration tests for isolation).
 */
export function resetRateLimiters(): void {
  getMemoryStore().clear();
  globalForRateLimit.__attendanceRlEpoch = getEpoch() + 1;
}

function checkMemoryRateLimit(
  scopedKey: string,
  limit: number,
  windowMs: number,
  nowMs: number,
): RateLimitResult {
  const store = getMemoryStore();
  const cutoff = nowMs - windowMs;

  // Periodic lightweight cleanup to keep memory bounded under high cardinality
  if (store.size > 5000) {
    for (const [k, entry] of store.entries()) {
      const latest = entry.timestamps[entry.timestamps.length - 1] ?? 0;
      if (latest <= cutoff) {
        store.delete(k);
      }
    }
  }

  let entry = store.get(scopedKey);
  if (!entry) {
    entry = { timestamps: [] };
    store.set(scopedKey, entry);
  }

  // Prune expired timestamps outside the sliding window
  while (entry.timestamps.length > 0 && entry.timestamps[0]! <= cutoff) {
    entry.timestamps.shift();
  }

  if (entry.timestamps.length >= limit) {
    const oldest = entry.timestamps[0] ?? nowMs;
    const resetAtMs = oldest + windowMs;
    const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
    return {
      allowed: false,
      limit,
      remaining: 0,
      retryAfterSec,
      resetAtMs,
      backend: "memory",
    };
  }

  entry.timestamps.push(nowMs);
  const remaining = Math.max(0, limit - entry.timestamps.length);
  const resetAtMs = (entry.timestamps[0] ?? nowMs) + windowMs;

  return {
    allowed: true,
    limit,
    remaining,
    retryAfterSec: 0,
    resetAtMs,
    backend: "memory",
  };
}

async function checkRedisRateLimit(
  scopedKey: string,
  limit: number,
  windowMs: number,
  nowMs: number,
): Promise<RateLimitResult | null> {
  const redis = getRedis();
  if (!redis) return null;

  try {
    if (redis.status === "wait") {
      await redis.connect();
    }

    const cutoff = nowMs - windowMs;
    const member = `${nowMs}:${Math.random().toString(36).slice(2, 10)}`;

    // Remove expired entries & inspect count before adding
    await redis.zremrangebyscore(scopedKey, 0, cutoff);
    const currentCount = await redis.zcard(scopedKey);

    if (currentCount >= limit) {
      const oldestWithScore = await redis.zrange(scopedKey, 0, 0, "WITHSCORES");
      const oldestTs = oldestWithScore.length >= 2 ? Number(oldestWithScore[1]) : nowMs;
      const resetAtMs = oldestTs + windowMs;
      const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
      return {
        allowed: false,
        limit,
        remaining: 0,
        retryAfterSec,
        resetAtMs,
        backend: "redis",
      };
    }

    const pipeline = redis.multi();
    pipeline.zadd(scopedKey, nowMs, member);
    pipeline.pexpire(scopedKey, windowMs + 1000);
    await pipeline.exec();

    const remaining = Math.max(0, limit - (currentCount + 1));
    return {
      allowed: true,
      limit,
      remaining,
      retryAfterSec: 0,
      resetAtMs: nowMs + windowMs,
      backend: "redis",
    };
  } catch {
    // Graceful fallback to in-memory limiter if Redis is unavailable
    return null;
  }
}

/**
 * Sliding-window rate limiter supporting Redis (when REDIS_URL is configured)
 * with automatic in-memory fallback.
 */
export async function checkRateLimit(opts: RateLimitCheckOptions): Promise<RateLimitResult> {
  const limit = Math.max(1, Math.floor(opts.limit));
  const windowMs = opts.windowMs ?? DEFAULT_WINDOW_MS;
  const nowMs = opts.nowMs ?? Date.now();
  const scopedKey = `rl:v${getEpoch()}:${opts.key}`;

  // When deterministic custom timestamps are provided in unit tests, use memory store directly
  if (opts.nowMs === undefined) {
    const redisResult = await checkRedisRateLimit(scopedKey, limit, windowMs, nowMs);
    if (redisResult) return redisResult;
  }

  return checkMemoryRateLimit(scopedKey, limit, windowMs, nowMs);
}

/**
 * Helper for scan & attendance endpoints:
 * - Strictly enforces ATTEMPT_RATE_LIMIT_PER_DEVICE per hashed device ID (default 10/min).
 * - Enforces a campus-NAT-safe per-IP ceiling (min 600/min or 60x device limit) so 500 students
 *   behind one Trinity University campus Wi-Fi NAT gateway never trigger false lockouts.
 */
export async function enforceDeviceAndIpRateLimit(params: {
  endpoint: string;
  rawDeviceId: string;
  ip: string;
  perDeviceLimit: number;
  windowMs?: number;
}): Promise<{ allowed: true } | { allowed: false; scope: "device" | "ip"; result: RateLimitResult }> {
  const windowMs = params.windowMs ?? DEFAULT_WINDOW_MS;
  const deviceHash = hashDeviceId(params.rawDeviceId);

  const deviceCheck = await checkRateLimit({
    key: `${params.endpoint}:dev:${deviceHash}`,
    limit: params.perDeviceLimit,
    windowMs,
  });
  if (!deviceCheck.allowed) {
    return { allowed: false, scope: "device", result: deviceCheck };
  }

  const ipLimit = Math.max(params.perDeviceLimit * 60, 600);
  const ipCheck = await checkRateLimit({
    key: `${params.endpoint}:ip:${params.ip}`,
    limit: ipLimit,
    windowMs,
  });
  if (!ipCheck.allowed) {
    return { allowed: false, scope: "ip", result: ipCheck };
  }

  return { allowed: true };
}

export function rateLimitExceededResponse(
  result: RateLimitResult,
  message = "Too many requests from this device. Please wait a moment and try again.",
) {
  return NextResponse.json(
    {
      error: {
        code: "RATE_LIMITED" as const,
        message,
        details: {
          limit: result.limit,
          retryAfterSec: result.retryAfterSec,
        },
      },
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(result.retryAfterSec),
        "X-RateLimit-Limit": String(result.limit),
        "X-RateLimit-Remaining": String(result.remaining),
      },
    },
  );
}
