import assert from "node:assert/strict";
import test from "node:test";
import type { Pool, PoolClient } from "pg";
import { connect, credentialPoolOptions, onCredentialsRejected } from "../src/db";
import {
  databaseCredentials,
  environmentWithSecrets,
  forgetSecret,
  secretPoolConfig,
  setSecretFetcher,
} from "../src/secrets";

const DB_ARN = "arn:aws:secretsmanager:ap-southeast-1:123456789012:secret:rds-db";
const KEY_ARN = "arn:aws:secretsmanager:ap-southeast-1:123456789012:secret:openrouter";

function fakeSecrets(values: Record<string, string>): { reads: string[] } {
  const reads: string[] = [];
  setSecretFetcher(async (id) => {
    reads.push(id);
    if (!(id in values)) throw new Error("secret not found");
    return values[id];
  });
  return { reads };
}

test.afterEach(() => {
  setSecretFetcher();
  onCredentialsRejected(undefined);
});

test("the OpenRouter key is read from its secret only when no plain key is set", async () => {
  const { reads } = fakeSecrets({ [KEY_ARN]: " sk-from-secret \n" });
  const env = await environmentWithSecrets({ OPENROUTER_API_KEY_SECRET_ARN: KEY_ARN, OPENROUTER_API_KEY: "" });
  assert.equal(env.OPENROUTER_API_KEY, "sk-from-secret");
  const plain = await environmentWithSecrets({
    OPENROUTER_API_KEY_SECRET_ARN: KEY_ARN,
    OPENROUTER_API_KEY: "sk-plain",
  });
  assert.equal(plain.OPENROUTER_API_KEY, "sk-plain");
  assert.deepEqual(reads, [KEY_ARN]);
});

test("database settings come from the secret, and the password is read per connection", async () => {
  const values: Record<string, string> = { [DB_ARN]: JSON.stringify({ username: "tradetrust", password: "first" }) };
  const { reads } = fakeSecrets(values);
  const config = await secretPoolConfig({
    DATABASE_SECRET_ARN: DB_ARN,
    DATABASE_HOST: "prod.cluster.ap-southeast-1.rds.amazonaws.com",
    DATABASE_NAME: "tradetrust_production",
  });
  assert.equal(config.user, "tradetrust");
  assert.equal(config.port, 5432);
  assert.equal(config.database, "tradetrust_production");
  const password = config.password as () => Promise<string>;
  assert.equal(await password(), "first");
  assert.equal(reads.length, 1);

  values[DB_ARN] = JSON.stringify({ username: "tradetrust", password: "rotated" });
  assert.equal(await password(), "first");
  forgetSecret(DB_ARN);
  assert.equal(await password(), "rotated");
  assert.equal(reads.length, 2);
});

test("a database secret must be JSON with a username and password, and the error never repeats it", async () => {
  fakeSecrets({ a: "not json secret-value", b: JSON.stringify({ username: "u" }) });
  await assert.rejects(databaseCredentials("a"), (error: Error) => {
    assert.equal(error.message, "database secret is not JSON");
    assert.equal(error.message.includes("secret-value"), false);
    return true;
  });
  await assert.rejects(databaseCredentials("b"), /needs a username and a password/);
});

test("a secret ARN without a host or database name is refused", async () => {
  fakeSecrets({});
  await assert.rejects(secretPoolConfig({ DATABASE_SECRET_ARN: DB_ARN, DATABASE_NAME: "db" }), /DATABASE_HOST/);
  await assert.rejects(
    secretPoolConfig({ DATABASE_SECRET_ARN: DB_ARN, DATABASE_HOST: "h", DATABASE_NAME: "db", DATABASE_PORT: "x" }),
    /not a port number/,
  );
});

test("a failed secret read is retried on the next request", async () => {
  let calls = 0;
  setSecretFetcher(async () => {
    calls += 1;
    if (calls === 1) throw new Error("throttled");
    return "sk-later";
  });
  const env = { OPENROUTER_API_KEY_SECRET_ARN: KEY_ARN };
  await assert.rejects(environmentWithSecrets(env), /throttled/);
  assert.equal((await environmentWithSecrets(env)).OPENROUTER_API_KEY, "sk-later");
});

test("a remote database host uses TLS with the RDS CA, a local one does not", () => {
  const remote = credentialPoolOptions({ host: "db.ap-southeast-1.rds.amazonaws.com", database: "d" }, true);
  assert.equal(remote.max, 1);
  assert.equal((remote.ssl as { rejectUnauthorized: boolean }).rejectUnauthorized, true);
  assert.equal(credentialPoolOptions({ host: "localhost", database: "d" }, false).ssl, undefined);
});

function fakePool(failures: unknown[]): { pool: Pool; attempts: () => number } {
  let attempts = 0;
  const pool = {
    async connect() {
      attempts += 1;
      const failure = failures.shift();
      if (failure) throw failure;
      return {} as PoolClient;
    },
  } as unknown as Pool;
  return { pool, attempts: () => attempts };
}

test("a rejected password refreshes the credentials and connects once more", async () => {
  let refreshed = 0;
  onCredentialsRejected(() => {
    refreshed += 1;
  });
  const { pool, attempts } = fakePool([Object.assign(new Error("password authentication failed"), { code: "28P01" })]);
  await connect(pool);
  assert.equal(refreshed, 1);
  assert.equal(attempts(), 2);
});

test("other connection errors are not retried", async () => {
  onCredentialsRejected(() => assert.fail("must not refresh"));
  const { pool, attempts } = fakePool([Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })]);
  await assert.rejects(connect(pool), /timeout/);
  assert.equal(attempts(), 1);
});
