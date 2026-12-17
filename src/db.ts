import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { parse } from "pg-connection-string";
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

const TLS_REQUIRED = new Set(["require", "verify-ca", "verify-full"]);

/** pg accepts `postgres://user:pass@/db`, which the WHATWG parser rejects. */
function withoutSslQuery(databaseUrl: string): string {
  const queryAt = databaseUrl.indexOf("?");
  if (queryAt < 0) return databaseUrl;
  const kept = databaseUrl
    .slice(queryAt + 1)
    .split("&")
    .filter((part) => {
      const key = decodeURIComponent(part.split("=", 1)[0] || "").toLowerCase();
      return key !== "sslmode" && key !== "uselibpqcompat";
    });
  return kept.length ? `${databaseUrl.slice(0, queryAt)}?${kept.join("&")}` : databaseUrl.slice(0, queryAt);
}

function sslMode(databaseUrl: string): string {
  const queryAt = databaseUrl.indexOf("?");
  if (queryAt < 0) return "";
  for (const part of databaseUrl.slice(queryAt + 1).split("&")) {
    const [rawKey, rawValue = ""] = part.split("=");
    if (decodeURIComponent(rawKey || "").toLowerCase() === "sslmode") return decodeURIComponent(rawValue).toLowerCase();
  }
  return "";
}

/** An empty host or a socket path is local. A host query parameter overrides the URL hostname. */
function localPostgresHost(host: string | null | undefined): boolean {
  const value = host ?? "";
  if (!value) return true;
  return value.split(",").every((part) => {
    const name = part.trim().toLowerCase();
    return !name || name === "localhost" || name === "127.0.0.1" || name.startsWith("/");
  });
}

/** Drop sslmode from the URL and set TLS directly. pg warns when sslmode is require. */
export function poolOptions(databaseUrl: string, onLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME)): PoolConfig {
  const connectionString = withoutSslQuery(databaseUrl);
  const local = localPostgresHost(parse(connectionString).host);
  const requireTls = TLS_REQUIRED.has(sslMode(databaseUrl));
  return {
    connectionString,
    max: onLambda ? 1 : 10,
    idleTimeoutMillis: onLambda ? 10_000 : undefined,
    ssl: local && !requireTls ? undefined : { rejectUnauthorized: true, ca: amazonRdsCa() },
  };
}

/** Settings from Secrets Manager: TLS with the RDS CA unless the host is local. */
export function credentialPoolOptions(
  base: PoolConfig,
  onLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME),
): PoolConfig {
  const local = localPostgresHost(base.host);
  return {
    ...base,
    max: onLambda ? 1 : 10,
    idleTimeoutMillis: onLambda ? 10_000 : undefined,
    ssl: local ? undefined : { rejectUnauthorized: true, ca: amazonRdsCa() },
  };
}

/** A connection string, or connection settings built from a Secrets Manager secret. */
export function getPool(source: string | PoolConfig): Pool {
  if (pool) return pool;
  const onLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  pool = new Pool(typeof source === "string" ? poolOptions(source, onLambda) : credentialPoolOptions(source, onLambda));
  pool.on("error", () => {
    console.error(JSON.stringify({ event: "db_pool_error" }));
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

const INVALID_PASSWORD = "28P01";
let refreshCredentials: (() => void) | undefined;

/** Called when the database rejects the password, so the next connection reads the secret again. */
export function onCredentialsRejected(refresh: (() => void) | undefined): void {
  refreshCredentials = refresh;
}

/** A rejected password is retried once with freshly read credentials, which covers a rotation. */
export async function connect(db: Pool): Promise<PoolClient> {
  try {
    return await db.connect();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code !== INVALID_PASSWORD || !refreshCredentials) throw error;
    refreshCredentials();
    return db.connect();
  }
}

export async function withClient<T>(db: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await connect(db);
  try {
    return await run(client);
  } finally {
    client.release();
  }
}

async function applyMigrations(client: PoolClient, directory: string, files: string[]): Promise<void> {
  const [file, ...rest] = files;
  if (!file) return;
  const applied = await client.query("SELECT 1 FROM schema_migrations WHERE id = $1", [file]);
  if (!applied.rowCount) {
    const sql = readFileSync(path.join(directory, file), "utf8");
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [file]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  await applyMigrations(client, directory, rest);
}

function releaseMigrationClient(client: PoolClient, unlockError: unknown): void {
  if (unlockError instanceof Error) client.release(unlockError);
  else if (unlockError) client.release(new Error("advisory unlock failed"));
  else client.release();
}

export async function migrate(db: Pool, directory = path.join(process.cwd(), "migrations")): Promise<void> {
  const client = await connect(db);
  let migrationError: unknown;
  let unlockError: unknown;
  try {
    await client.query("SELECT pg_advisory_lock(184202)");
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const files = readdirSync(directory)
      .filter((name) => name.endsWith(".sql"))
      .sort((left, right) => left.localeCompare(right));
    await applyMigrations(client, directory, files);
  } catch (error) {
    migrationError = error;
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(184202)");
    } catch (error) {
      unlockError = error;
    } finally {
      releaseMigrationClient(client, unlockError);
    }
  }
  if (migrationError) throw migrationError;
  if (unlockError) throw unlockError;
}
