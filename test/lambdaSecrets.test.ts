import assert from "node:assert/strict";
import test from "node:test";
import { closePool } from "../src/db";
import { migrate } from "../src/lambda";
import { setSecretFetcher } from "../src/secrets";

// The Lambda environment as the template sets it when secrets live in Secrets Manager: ARNs, no values.
const local = new URL(
  process.env.DATABASE_URL || "postgres://template_generator:template_generator@localhost:54329/template_generator",
);
const DB_ARN = "arn:aws:secretsmanager:ap-southeast-1:123456789012:secret:rds-db";
process.env.DATABASE_URL = "";
process.env.DATABASE_SECRET_ARN = DB_ARN;
process.env.DATABASE_HOST = local.hostname;
process.env.DATABASE_PORT = local.port;
process.env.DATABASE_NAME = local.pathname.slice(1);

test("with only a secret ARN in its environment, the Lambda reads the credentials and migrates", async () => {
  const reads: string[] = [];
  setSecretFetcher(async (id) => {
    reads.push(id);
    return JSON.stringify({
      username: decodeURIComponent(local.username),
      password: decodeURIComponent(local.password),
    });
  });
  try {
    const result = await migrate();
    assert.ok(result.migrations.includes("001_init.sql"));
    assert.ok(reads.length >= 1);
    assert.ok(reads.every((id) => id === DB_ARN));
  } finally {
    setSecretFetcher();
    await closePool();
  }
});
