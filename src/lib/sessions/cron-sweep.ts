import { createDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { runSessionSweep } from "@/lib/sessions/service";
import { getEnv } from "@/lib/env";

async function main() {
  const env = getEnv();
  const db = createDb(env.DATABASE_URL);
  try {
    await runMigrations(db);
    const result = await runSessionSweep(db, { ip: "127.0.0.1" });
    console.log(JSON.stringify({ status: "ok", ...result }, null, 2));
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error("Session sweep failed:", err);
  process.exit(1);
});
