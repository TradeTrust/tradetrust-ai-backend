import { getConfig } from "./config";
import { closePool, getPool, migrate } from "./db";

async function main(): Promise<void> {
  const config = getConfig();
  const db = getPool(config.databaseUrl);
  await migrate(db);
  await closePool();
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "migration failed");
    process.exit(1);
  });
}
