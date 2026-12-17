import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { Pool } from "pg";
import { getConfig } from "../src/config";
import { keepSession } from "../src/replay";
import { route } from "../src/service";

process.env.NODE_ENV = "test";
process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.ALLOW_TEST_TOKENS = "true";
process.env.TEST_TOKEN_KEY = "test-key-test-key-test-key";

test("an empty attempt cap uses the fallback and zero stays zero", () => {
  assert.equal(getConfig({ DAILY_ATTEMPTS: "" }).dailyAttempts, 3);
  assert.equal(getConfig({}).dailyAttempts, 3);
  assert.equal(getConfig({ DAILY_ATTEMPTS: "0" }).dailyAttempts, 0);
  assert.equal(getConfig({ DAILY_ATTEMPTS: "-1" }).dailyAttempts, 3);
  assert.equal(getConfig({ DAILY_ATTEMPTS: "nope" }).dailyAttempts, 3);
});

test("a mistyped spend or hold setting falls back instead of turning the spend cap off", () => {
  const config = getConfig({ DAILY_SPEND_CEILING_USD: "ten", ESTIMATED_MAX_COST_USD: "-1", STALE_HOLD_SECONDS: "x" });
  assert.equal(config.spendCeilingUsd, 10);
  assert.equal(config.estimatedMaxCostUsd, 0.2);
  assert.equal(config.staleHoldSeconds, 200);
  assert.equal(getConfig({ DAILY_SPEND_CEILING_USD: "0" }).spendCeilingUsd, 0);
  assert.equal(getConfig({ STALE_HOLD_SECONDS: "90.7" }).staleHoldSeconds, 90);
});

test("a successful response still carries an issued session", async () => {
  const request = new Request("http://localhost/health");
  keepSession(request, "issued-session");
  const response = await route(request, { pool: {} as Pool, config: getConfig() });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-session-token"), "issued-session");
});

test("an exception response keeps a session issued before the failure", async () => {
  const token = await new SignJWT({ email: "user@example.com", email_verified: true })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("user-1")
    .setIssuer("https://accounts.google.com")
    .setAudience("test-client")
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.TEST_TOKEN_KEY));
  const request = new Request("http://localhost/template-generator/quota", {
    headers: { authorization: `Bearer ${token}` },
  });
  keepSession(request, "issued-session");
  const logs: string[] = [];
  const original = console.error;
  console.error = (line?: unknown) => {
    logs.push(String(line));
  };
  const pool = {
    connect() {
      throw new Error("connect failed postgres://user:secret@db.internal/app token eyJaaa.bbbb.cccc");
    },
  } as unknown as Pool;
  try {
    const response = await route(request, { pool, config: getConfig() });
    assert.equal(response.status, 500);
    assert.equal(response.headers.get("x-session-token"), "issued-session");
    assert.deepEqual(await response.json(), { code: "SERVICE_DOWN" });
  } finally {
    console.error = original;
  }
  const logged = logs.join("\n");
  assert.match(logged, /handler_failed/);
  assert.match(logged, /connect failed/);
  assert.doesNotMatch(logged, /user:secret/);
  assert.doesNotMatch(logged, /eyJaaa/);
});
