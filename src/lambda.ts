import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { PoolConfig } from "pg";
import { getConfig } from "./config";
import { getPool, migrate as applyMigrations, onCredentialsRejected } from "./db";
import { createOpenRouterClient } from "./openrouter";
import { forgetSecret, secretPoolConfig } from "./secrets";
import { App, describeFailure, handleAnonymise, logServiceFailure, route } from "./service";

type HeaderValue = string | undefined;

/** Function URL payload format 2.0. The body is base64 when the browser sends a file. */
export type FunctionUrlEvent = {
  rawPath?: string;
  headers?: Record<string, HeaderValue>;
  requestContext?: { http?: { method?: string } };
  body?: string | null;
  isBase64Encoded?: boolean;
};

export type FunctionUrlResult = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
};

type Resolved = { env: NodeJS.ProcessEnv; database: string | PoolConfig };
let resolved: Promise<Resolved> | undefined;

/** Reads the database secret once per container. A failure is not kept, so the next request tries again. */
async function resolveOnce(): Promise<Resolved> {
  resolved ??= (async () => {
    const env = process.env;
    const secretArn = (env.DATABASE_SECRET_ARN || "").trim();
    if (!secretArn) return { env, database: getConfig(env).databaseUrl };
    onCredentialsRejected(() => forgetSecret(secretArn));
    return { env, database: await secretPoolConfig(env) };
  })().catch((error: unknown) => {
    resolved = undefined;
    throw error;
  });
  return resolved;
}

async function application(): Promise<App> {
  const { env, database } = await resolveOnce();
  const config = getConfig(env);
  const ai = config.aiEnabled ? createOpenRouterClient(config) : undefined;
  return { pool: getPool(database), config, ai };
}

/** One Function URL serves health, quota, and generate. */
function result(response: Response, body: string): FunctionUrlResult {
  const headersOut: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headersOut[key] = value;
  });
  return { statusCode: response.status, headers: headersOut, body };
}

export async function handler(event: FunctionUrlEvent): Promise<FunctionUrlResult> {
  try {
    const method = event.requestContext?.http?.method || "GET";
    const headers = new Headers();
    for (const [key, value] of Object.entries(event.headers || {})) {
      if (value) headers.set(key, value);
    }
    let body: Buffer | undefined;
    if (method !== "GET" && method !== "HEAD" && event.body) {
      body = event.isBase64Encoded ? Buffer.from(event.body, "base64") : Buffer.from(event.body);
    }
    const request = new Request(`https://api.local${event.rawPath || "/"}`, {
      method,
      headers,
      body: body ? new Uint8Array(body) : undefined,
    });
    const response = await route(request, await application());
    return result(response, await response.text());
  } catch (error) {
    logServiceFailure(error);
    return {
      statusCode: 500,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify({ code: "SERVICE_DOWN" }),
    };
  }
}

/** Daily EventBridge handler. Clears Google ids idle for 90 days. */
export async function anonymise(): Promise<{ cleared: number }> {
  const app = await application();
  const cleared = await handleAnonymise(app);
  console.info(JSON.stringify({ event: "anonymise", cleared }));
  return { cleared };
}

/** `migrations/` sits beside the handler in the Lambda package, and one level up when run from src. */
function migrationsDirectory(): string {
  const candidates = [path.join(__dirname, "migrations"), path.join(__dirname, "..", "migrations")];
  const directory = candidates.find((candidate) => existsSync(candidate));
  if (!directory) throw new Error("migrations directory is missing");
  return directory;
}

/**
 * Invoked by the deploy workflow after `sam deploy`. Runs inside the database's VPC, so a private
 * database needs no other route. Already applied files are skipped; a failure throws so the invoke fails.
 */
export async function migrate(): Promise<{ migrations: string[] }> {
  const directory = migrationsDirectory();
  try {
    const { pool } = await application();
    await applyMigrations(pool, directory);
  } catch (error) {
    logServiceFailure(error);
    // The deploy log shows this message, so it carries the cause with secrets removed.
    throw new Error(`migration failed: ${describeFailure(error)}`, { cause: error });
  }
  const migrations = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort((left, right) => left.localeCompare(right));
  console.info(JSON.stringify({ event: "migrate", migrations }));
  return { migrations };
}
