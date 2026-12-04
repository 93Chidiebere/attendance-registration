import { createDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { getEnv } from "@/lib/env";

async function main() {
  const env = getEnv();
  const db = createDb(env.DATABASE_URL);
  try {
    const result = await runMigrations(db);
    console.log(
      JSON.stringify(
        {
          status: "ok",
          driver: db.driver,
          applied: result.applied,
          skipped: result.skipped,
        },
        null,
        2,
      ),
    );
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
