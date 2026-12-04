import path from "path";
import { createDb } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";
import { importFromPortalAdapter } from "@/lib/portal/importer";
import { getEnv } from "@/lib/env";

async function main() {
  const env = getEnv();
  const db = createDb(env.DATABASE_URL);
  try {
    await runMigrations(db);
    const seedDir = path.resolve(process.cwd(), "seeds/trinity-pilot-dataset");
    const adapter = CsvPortalAdapter.fromDirectory(seedDir);
    const summary = await importFromPortalAdapter(db, adapter, {
      actorId: null,
      ip: "127.0.0.1",
    });
    console.log(JSON.stringify({ status: "ok", summary }, null, 2));
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
