import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import type { PoolConfig } from "pg";

/**
 * Secret values are read from AWS Secrets Manager at run time, so the Lambda environment holds
 * only secret ARNs. DATABASE_URL and OPENROUTER_API_KEY still work for local runs and tests.
 */

export type SecretFetcher = (secretId: string) => Promise<string>;

let client: SecretsManagerClient | undefined;

const awsFetcher: SecretFetcher = async (secretId) => {
  client ??= new SecretsManagerClient({});
  const result = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
  if (typeof result.SecretString !== "string") throw new Error("secret has no string value");
  return result.SecretString;
};

let fetcher: SecretFetcher = awsFetcher;
const cache = new Map<string, Promise<string>>();

/** Tests replace the AWS call. Passing nothing restores it. */
export function setSecretFetcher(next?: SecretFetcher): void {
  fetcher = next ?? awsFetcher;
  cache.clear();
}

/** One request per secret per container. A failed read is not cached. */
export function readSecret(secretId: string): Promise<string> {
  let value = cache.get(secretId);
  if (!value) {
    value = fetcher(secretId);
    cache.set(secretId, value);
    value.catch(() => cache.delete(secretId));
  }
  return value;
}

/** The next read fetches the secret again, for example after the password was rotated. */
export function forgetSecret(secretId: string): void {
  cache.delete(secretId);
}

export type DatabaseCredentials = { username: string; password: string };

/** An RDS-managed secret, or any secret in the same shape: JSON with username and password. */
export async function databaseCredentials(secretId: string): Promise<DatabaseCredentials> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readSecret(secretId));
  } catch (error) {
    // No cause on purpose: the parser's message quotes the input, which here is the secret.
    // eslint-disable-next-line preserve-caught-error
    if (error instanceof SyntaxError) throw new Error("database secret is not JSON");
    throw error;
  }
  const { username, password } = (parsed ?? {}) as Record<string, unknown>;
  if (typeof username !== "string" || !username || typeof password !== "string" || !password) {
    throw new Error("database secret needs a username and a password");
  }
  return { username, password };
}

/** Fills OPENROUTER_API_KEY from its secret when only the ARN is set. */
export async function environmentWithSecrets(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const resolved = { ...env };
  const keyArn = (env.OPENROUTER_API_KEY_SECRET_ARN || "").trim();
  if (!resolved.OPENROUTER_API_KEY && keyArn) {
    resolved.OPENROUTER_API_KEY = (await readSecret(keyArn)).trim();
  }
  return resolved;
}

/**
 * Connection settings for a database whose credentials live in Secrets Manager.
 * Each new connection asks for the password, so a rotated password is picked up after `forgetSecret`.
 */
export async function secretPoolConfig(env: NodeJS.ProcessEnv): Promise<PoolConfig> {
  const secretId = (env.DATABASE_SECRET_ARN || "").trim();
  const host = (env.DATABASE_HOST || "").trim();
  const database = (env.DATABASE_NAME || "").trim();
  if (!secretId || !host || !database) {
    throw new Error("DATABASE_SECRET_ARN needs DATABASE_HOST and DATABASE_NAME");
  }
  const port = Number(env.DATABASE_PORT || 5432);
  if (!Number.isInteger(port) || port <= 0) throw new Error("DATABASE_PORT is not a port number");
  const { username } = await databaseCredentials(secretId);
  return {
    host,
    port,
    database,
    user: username,
    password: async () => (await databaseCredentials(secretId)).password,
  };
}
