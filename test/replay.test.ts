import assert from "node:assert/strict";
import test from "node:test";
import { getConfig } from "../src/config";
import { closePool, getPool, migrate } from "../src/db";
import { rememberToken, sessionKey, signSession } from "../src/replay";
import { route } from "../src/service";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgres://template_generator:template_generator@localhost:54329/template_generator";
process.env.GOOGLE_CLIENT_IDS = "test-client";
process.env.ALLOW_TEST_TOKENS = "true";
process.env.TEST_TOKEN_KEY = "test-key-test-key-test-key";
process.env.AI_ENABLED = "false";

test("a presented token is accepted once and a session token can call quota", async () => {
  const pool = getPool(process.env.DATABASE_URL as string);
  await migrate(pool);
  const token = `presented-${Date.now()}`;
  const exp = Math.floor(Date.now() / 1000) + 120;
  assert.equal(await rememberToken(pool, token, exp), true);
  assert.equal(await rememberToken(pool, token, exp), false);

  const session = await signSession(
    await sessionKey(pool),
    { sub: "replay-user", email: "replay@example.com", emailVerified: true },
    exp,
    "test-client",
  );
  const response = await route(
    new Request("http://localhost/template-generator/quota", { headers: { authorization: `Bearer ${session}` } }),
    { config: getConfig(), pool, ai: { enabled: false } },
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as { attemptsRemaining: number };
  assert.equal(typeof body.attemptsRemaining, "number");
  await closePool();
});
