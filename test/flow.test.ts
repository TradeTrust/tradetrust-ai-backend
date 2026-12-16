import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { Pool } from "pg";
import { AiClient } from "../src/ai";
import { getConfig } from "../src/config";
import { closePool, getPool, migrate } from "../src/db";
import { App, handleAnonymise, handleGenerate, handleQuota } from "../src/service";
import { sgtDay } from "../src/sgt";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgres://template_generator:template_generator@localhost:54329/template_generator";
process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.ALLOW_TEST_TOKENS = "true";
process.env.TEST_TOKEN_KEY = "test-key-test-key-test-key";
process.env.AI_ENABLED = "false";

const output = {
  template: "<p></p>",
  stylesheet: "p{}",
  credentialSubject: { name: "" },
  context: {},
  fields: [],
};

function png(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function upload(token: string, consent = "true", origin?: string, extra: Record<string, string> = {}): Request {
  const boundary = "----tgflow";
  const file = png();
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="consent"\r\n\r\n${consent}\r\n`),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="scan.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "content-type": `multipart/form-data; boundary=${boundary}`,
  };
  if (origin) headers.origin = origin;
  Object.assign(headers, extra);
  return new Request("http://localhost/template-generator/generate", {
    method: "POST",
    headers,
    body,
  });
}

function quotaRequest(token?: string, origin?: string, extra: Record<string, string> = {}): Request {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (origin) headers.set("origin", origin);
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  return new Request("http://localhost/template-generator/quota", { headers });
}

async function sign(sub: string, email = "lead@example.com", extra: Record<string, unknown> = {}): Promise<string> {
  return new SignJWT({ email, email_verified: true, ...extra })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setIssuer("https://accounts.google.com")
    .setAudience("test-client")
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.TEST_TOKEN_KEY));
}

function appFor(pool: Pool, overrides: Partial<App["config"]> = {}, ai?: AiClient): App {
  return { pool, config: { ...getConfig(), ...overrides }, ai };
}

async function rows(
  pool: Pool,
  userId: string,
): Promise<Array<{ status: string; outcome: string | null; cost: string | null }>> {
  const result = await pool.query(
    "SELECT status, outcome, cost::text FROM generations WHERE user_id = $1 ORDER BY created_at",
    [userId],
  );
  return result.rows;
}

let pool: Pool;

test.before(async () => {
  pool = getPool(process.env.DATABASE_URL as string);
  await migrate(pool);
});

test.beforeEach(async () => {
  await pool.query("TRUNCATE generations, role_rules, users");
});

test.after(async () => {
  await closePool();
});

test("quota rejects a missing token and otherwise creates the user without storing the email", async () => {
  const missing = await handleQuota(quotaRequest(), appFor(pool));
  assert.equal(missing.status, 401);

  const token = await sign("sub-1", "lead@example.com");
  const response = await handleQuota(quotaRequest(token), appFor(pool));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.attemptsRemaining, 3);
  assert.equal(body.limit, 3);
  assert.equal(body.serviceAvailable, true);
  assert.equal(body.unavailableReason, null);
  assert.match(body.resetsAt, /^\d{4}-\d{2}-\d{2}T00:00:00\+08:00$/);

  const stored = await pool.query("SELECT google_sub FROM users WHERE google_sub = 'sub-1'");
  assert.deepEqual(stored.rows, [{ google_sub: "sub-1" }]);
  const emailColumn = await pool.query(
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'email'",
  );
  assert.equal(emailColumn.rowCount, 0);
});

test("generate does not reserve an attempt while the model client is absent", async () => {
  const token = await sign("sub-2");
  const response = await handleGenerate(upload(token), appFor(pool, { aiEnabled: false }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "SERVICE_DOWN");
  const count = await pool.query("SELECT count(*)::int AS n FROM generations");
  assert.equal(count.rows[0].n, 0);
});

test("a failed upload does not reserve an attempt", async () => {
  const token = await sign("sub-3");
  const response = await handleGenerate(
    upload(token, "false"),
    appFor(
      pool,
      { aiEnabled: true },
      {
        async generate() {
          throw new Error("should not be called");
        },
      },
    ),
  );
  assert.equal(response.status, 400);
  const count = await pool.query("SELECT count(*)::int AS n FROM generations");
  assert.equal(count.rows[0].n, 0);
});

test("a successful stand-in call uses an attempt and a later sign-in keeps the count", async () => {
  const token = await sign("sub-4");
  const ai: AiClient = {
    async generate() {
      return { ok: true, output, costUsd: 0.05 };
    },
  };
  const app = appFor(pool, { aiEnabled: true }, ai);
  const generated = await handleGenerate(upload(token), app);
  assert.equal(generated.status, 200);
  assert.equal((await generated.json()).attemptsRemaining, 2);

  const again = await handleQuota(quotaRequest(token), app);
  assert.equal((await again.json()).attemptsRemaining, 2);
  const user = await pool.query("SELECT user_id FROM users WHERE google_sub = 'sub-4'");
  const stored = await rows(pool, user.rows[0].user_id);
  assert.equal(stored[0].status, "success");
  assert.equal(stored[0].cost, "0.050000");
});

test("a provider that is never reached releases the attempt", async () => {
  const token = await sign("sub-5");
  const ai: AiClient = {
    async generate() {
      return { ok: false, called: false, code: "SERVICE_DOWN" };
    },
  };
  const response = await handleGenerate(upload(token), appFor(pool, { aiEnabled: true }, ai));
  assert.equal(response.status, 503);
  const quota = await handleQuota(quotaRequest(token), appFor(pool));
  assert.equal((await quota.json()).attemptsRemaining, 3);
});

test("an unusable model reply uses an attempt", async () => {
  const token = await sign("sub-invalid");
  const ai: AiClient = {
    async generate() {
      return { ok: false, called: true, code: "AI_INVALID_OUTPUT", costUsd: 0.01 };
    },
  };
  const response = await handleGenerate(upload(token), appFor(pool, { aiEnabled: true }, ai));
  assert.equal(response.status, 502);
  const quota = await handleQuota(quotaRequest(token), appFor(pool));
  assert.equal((await quota.json()).attemptsRemaining, 2);
  const user = await pool.query("SELECT user_id FROM users WHERE google_sub = 'sub-invalid'");
  const stored = await rows(pool, user.rows[0].user_id);
  assert.equal(stored[0].status, "failed");
  assert.equal(stored[0].outcome, "AI_INVALID_OUTPUT");
  assert.equal(stored[0].cost, "0.010000");
});

test("a timeout uses an attempt and records the estimated cost when none is reported", async () => {
  const token = await sign("sub-6");
  const ai: AiClient = {
    async generate() {
      return { ok: false, called: true, code: "AI_TIMEOUT" };
    },
  };
  const response = await handleGenerate(upload(token), appFor(pool, { aiEnabled: true, estimatedMaxCostUsd: 0.2 }, ai));
  assert.equal(response.status, 504);
  const user = await pool.query("SELECT user_id FROM users WHERE google_sub = 'sub-6'");
  const stored = await rows(pool, user.rows[0].user_id);
  assert.equal(stored[0].status, "failed");
  assert.equal(stored[0].outcome, "AI_TIMEOUT");
  assert.equal(stored[0].cost, "0.200000");
});

test("parallel calls cannot pass the attempt limit", async () => {
  const token = await sign("sub-7");
  const ai: AiClient = {
    async generate() {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ok: true, output };
    },
  };
  const app = appFor(pool, { aiEnabled: true, dailyAttempts: 1 }, ai);
  const [first, second] = await Promise.all([handleGenerate(upload(token), app), handleGenerate(upload(token), app)]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [200, 429]);
  const count = await pool.query("SELECT count(*)::int AS n FROM generations WHERE status = 'success'");
  assert.equal(count.rows[0].n, 1);
});

test("parallel calls cannot pass the daily spend ceiling", async () => {
  const token = await sign("sub-8");
  const ai: AiClient = {
    async generate() {
      return { ok: true, output };
    },
  };
  const app = appFor(pool, { aiEnabled: true, dailyAttempts: 5, spendCeilingUsd: 0.3, estimatedMaxCostUsd: 0.2 }, ai);
  const first = await handleGenerate(upload(token), app);
  const second = await handleGenerate(upload(token), app);
  assert.equal(first.status, 200);
  assert.equal(second.status, 503);
  assert.equal((await second.json()).code, "DAILY_LIMIT_REACHED");
});

test("a stale hold is treated as a failed attempt", async () => {
  const token = await sign("sub-9");
  await handleQuota(quotaRequest(token), appFor(pool));
  const user = await pool.query("SELECT user_id FROM users WHERE google_sub = 'sub-9'");
  await pool.query(
    `INSERT INTO generations (user_id, day, status, cost_reserved, held_at)
     VALUES ($1, $2, 'held', 0.2, now() - interval '4 minutes')`,
    [user.rows[0].user_id, sgtDay()],
  );
  const quota = await handleQuota(quotaRequest(token), appFor(pool));
  assert.equal((await quota.json()).attemptsRemaining, 2);
  const stored = await rows(pool, user.rows[0].user_id);
  assert.equal(stored[0].status, "failed");
  assert.equal(stored[0].cost, "0.200000");
});

test("an email rule sets the limit and an expired rule does not", async () => {
  await pool.query(
    `INSERT INTO role_rules (match_type, match_value, role, attempts_per_day, reason, added_by, expires_at)
     VALUES ('email', 'lead@example.com', 'tester', 50, 'trial', 'dev', NULL),
            ('email', 'old@example.com', 'tester', 40, 'ended', 'dev', now() - interval '1 day')`,
  );
  const current = await handleQuota(quotaRequest(await sign("sub-10", "lead@example.com")), appFor(pool));
  assert.equal((await current.json()).limit, 50);
  const expired = await handleQuota(quotaRequest(await sign("sub-11", "old@example.com")), appFor(pool));
  assert.equal((await expired.json()).limit, 3);
});

test("anonymisation clears the Google id, keeps the call row, and the next sign-in is a new user", async () => {
  const token = await sign("sub-12");
  const ai: AiClient = {
    async generate() {
      return { ok: true, output, costUsd: 0.01 };
    },
  };
  await handleGenerate(upload(token), appFor(pool, { aiEnabled: true }, ai));
  const first = await pool.query("SELECT user_id FROM users WHERE google_sub = 'sub-12'");
  await pool.query("UPDATE users SET last_seen_at = now() - interval '91 days' WHERE user_id = $1", [
    first.rows[0].user_id,
  ]);
  const cleared = await handleAnonymise(appFor(pool));
  assert.equal(cleared, 1);
  const oldRow = await pool.query(
    "SELECT google_sub, anonymised_at IS NOT NULL AS cleared FROM users WHERE user_id = $1",
    [first.rows[0].user_id],
  );
  assert.equal(oldRow.rows[0].google_sub, null);
  assert.equal(oldRow.rows[0].cleared, true);
  const kept = await pool.query("SELECT count(*)::int AS n FROM generations WHERE user_id = $1", [
    first.rows[0].user_id,
  ]);
  assert.equal(kept.rows[0].n, 1);
  await handleQuota(quotaRequest(token), appFor(pool));
  const next = await pool.query("SELECT user_id FROM users WHERE google_sub = 'sub-12'");
  assert.notEqual(next.rows[0].user_id, first.rows[0].user_id);
});

test("a developer is not limited and the role row cannot be deleted", async () => {
  await pool.query(
    `INSERT INTO role_rules (match_type, match_value, role, attempts_per_day, reason, added_by)
     VALUES ('email', 'dev@example.com', 'developer', 0, 'manual developer access', 'operator')`,
  );
  const token = await sign("sub-dev", "dev@example.com");
  const ai: AiClient = {
    async generate() {
      return { ok: true, output, costUsd: 0.5 };
    },
  };
  const blocked = await handleGenerate(upload(token), appFor(pool, { aiEnabled: false }));
  assert.equal(blocked.status, 503);
  const retainedEarly = await pool.query("SELECT retained FROM users WHERE google_sub = 'sub-dev'");
  assert.equal(retainedEarly.rows[0].retained, true);
  const none = await pool.query("SELECT count(*)::int AS n FROM generations");
  assert.equal(none.rows[0].n, 0);
  const app = appFor(pool, { aiEnabled: true, dailyAttempts: 1, spendCeilingUsd: 0.2, estimatedMaxCostUsd: 0.2 }, ai);
  const first = await handleGenerate(upload(token), app);
  const second = await handleGenerate(upload(token), app);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const quota = await handleQuota(quotaRequest(token), app);
  const body = await quota.json();
  assert.equal(body.unlimited, true);
  assert.equal(body.serviceAvailable, true);
  const kept = await pool.query("SELECT retained FROM users WHERE google_sub = 'sub-dev'");
  assert.equal(kept.rows[0].retained, true);
  await pool.query("UPDATE users SET last_seen_at = now() - interval '91 days' WHERE google_sub = 'sub-dev'");
  const cleared = await handleAnonymise(app);
  assert.equal(cleared, 0);
  const stillThere = await pool.query("SELECT google_sub FROM users WHERE google_sub = 'sub-dev'");
  assert.equal(stillThere.rows[0].google_sub, "sub-dev");
  await assert.rejects(
    pool.query("DELETE FROM role_rules WHERE role = 'developer'"),
    /developer role rules cannot be deleted/,
  );
});

test("an anonymise job that ignores retained still keeps a retained account's Google id", async () => {
  await pool.query(
    `INSERT INTO users (google_sub, retained, last_seen_at)
     VALUES ('sub-kept', true, now() - interval '91 days'), ('sub-idle', false, now() - interval '91 days')`,
  );
  await pool.query(
    `UPDATE users SET google_sub = NULL, anonymised_at = now()
     WHERE google_sub IS NOT NULL AND last_seen_at < now() - interval '90 days'`,
  );
  const kept = await pool.query("SELECT anonymised_at FROM users WHERE google_sub = 'sub-kept'");
  assert.equal(kept.rowCount, 1);
  assert.equal(kept.rows[0].anonymised_at, null);
  const idle = await pool.query("SELECT count(*)::int AS n FROM users WHERE google_sub = 'sub-idle'");
  assert.equal(idle.rows[0].n, 0);
  await pool.query("UPDATE users SET retained = false, google_sub = NULL WHERE google_sub = 'sub-kept'");
  const released = await pool.query("SELECT count(*)::int AS n FROM users WHERE google_sub = 'sub-kept'");
  assert.equal(released.rows[0].n, 0);
});

test("a signed-in netlify preview user uses the same daily cap", async () => {
  const preview = "deploy-preview-1160--tradetrust-dev.netlify.app";
  const secret = "preview-proxy-secret";
  const previewHeaders = { "x-forwarded-host": preview, "x-trusted-proxy": secret };
  const token = await sign("sub-preview");
  const ai: AiClient = {
    async generate() {
      return { ok: true, output, costUsd: 0.01 };
    },
  };
  const app = appFor(
    pool,
    {
      aiEnabled: true,
      dailyAttempts: 1,
      spendCeilingUsd: 10,
      estimatedMaxCostUsd: 0.2,
      trustedProxySecret: secret,
    },
    ai,
  );
  const first = await handleGenerate(upload(token, "true", undefined, previewHeaders), app);
  const second = await handleGenerate(upload(token, "true", undefined, previewHeaders), app);
  assert.equal(first.status, 200);
  assert.equal(second.status, 429);
  const quota = await handleQuota(quotaRequest(token, undefined, previewHeaders), app);
  const body = await quota.json();
  assert.equal(body.unlimited, false);
  assert.equal(body.limit, 1);
  assert.equal(body.attemptsRemaining, 0);
  const kept = await pool.query("SELECT retained FROM users WHERE google_sub = 'sub-preview'");
  assert.equal(kept.rows[0].retained, false);
  const spoof = await sign("sub-spoof");
  assert.equal((await handleGenerate(upload(spoof, "true", `https://${preview}`), app)).status, 200);
  assert.equal((await handleGenerate(upload(spoof, "true", `https://${preview}`), app)).status, 429);
  const production = await sign("sub-prod");
  assert.equal((await handleGenerate(upload(production), app)).status, 200);
  assert.equal((await handleGenerate(upload(production), app)).status, 429);
});
