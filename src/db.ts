import { existsSync, readFileSync, readdirSync } from "fs";
import path from "path";
import { Pool, PoolConfig, PoolClient } from "pg";

let pool: Pool | undefined;
let rdsCa: string | undefined;

/** Amazon RDS signs with its own CA. Node's default trust store does not include it. */
function amazonRdsCa(): string {
  if (rdsCa) return rdsCa;
  const candidates = [
    path.join(__dirname, "certs", "global-bundle.pem"),
    path.join(__dirname, "..", "certs", "global-bundle.pem"),
  ];
  const file = candidates.find((candidate) => existsSync(candidate));
  if (!file) throw new Error("RDS CA bundle is missing");
  rdsCa = readFileSync(file, "utf8");
  return rdsCa;
}

/** Drop sslmode from the URL and set TLS directly. pg warns when sslmode is require. */
export function poolOptions(databaseUrl: string, onLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME)): PoolConfig {
  const url = new URL(databaseUrl);
  url.searchParams.delete("sslmode");
  url.searchParams.delete("uselibpqcompat");
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return {
    connectionString: url.toString(),
    max: onLambda ? 1 : 10,
    idleTimeoutMillis: onLambda ? 10_000 : undefined,
    ssl: local ? undefined : { rejectUnauthorized: true, ca: amazonRdsCa() },
  };
}

export function getPool(databaseUrl: string): Pool {
  if (pool) return pool;
  const onLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  pool = new Pool(poolOptions(databaseUrl, onLambda));
  pool.on("error", (error) => {
    console.error(JSON.stringify({ event: "db_pool_error", message: error.message }));
  });
  if (onLambda) {
    pool.on("connect", (client) => {
      void client.query("SET idle_in_transaction_session_timeout = '10000'");
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (!pool) return;
  const current = pool;
  pool = undefined;
  await current.end();
}

export async function withClient<T>(db: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    return await run(client);
  } finally {
    client.release();
  }
}

export async function migrate(db: Pool, directory = path.join(process.cwd(), "migrations")): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const applied = await db.query("SELECT 1 FROM schema_migrations WHERE id = $1", [file]);
    if (applied.rowCount) continue;
    const sql = readFileSync(path.join(directory, file), "utf8");
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [file]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
