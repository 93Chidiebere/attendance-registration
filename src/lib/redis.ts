import Redis from "ioredis";
import { getEnv } from "@/lib/env";

export type RedisHealthStatus = "ok" | "disabled" | "error";

const globalForRedis = globalThis as unknown as {
  __attendanceRedis?: Redis | null;
  __attendanceRedisUrl?: string;
};

export function getRedis(): Redis | null {
  const { REDIS_URL } = getEnv();
  if (!REDIS_URL) return null;

  if (globalForRedis.__attendanceRedis === undefined || globalForRedis.__attendanceRedisUrl !== REDIS_URL) {
    const client = new Redis(REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      enableOfflineQueue: false,
    });
    client.on("error", () => {
      // Handled per operation / health check to avoid unhandled event crashes in dev
    });
    globalForRedis.__attendanceRedis = client;
    globalForRedis.__attendanceRedisUrl = REDIS_URL;
  }

  return globalForRedis.__attendanceRedis;
}

export async function pingRedis(): Promise<RedisHealthStatus> {
  const client = getRedis();
  if (!client) return "disabled";

  try {
    if (client.status === "wait") {
      await client.connect();
    }
    const pong = await client.ping();
    return pong === "PONG" ? "ok" : "error";
  } catch {
    return "error";
  }
}
