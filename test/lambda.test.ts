import assert from "node:assert/strict";
import test from "node:test";
import { closePool, getPool } from "../src/db";
import { getConfig } from "../src/config";
import { handler, migrate } from "../src/lambda";

test("the function url handler answers health without calling the model", async () => {
  const response = await handler({
    rawPath: "/health",
    headers: {},
    requestContext: { http: { method: "GET" } },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, JSON.stringify({ ok: true }));
});

test("a handler failure keeps the sanitized response and logs the cause", async () => {
  const logs: string[] = [];
  const original = console.error;
  console.error = (line?: unknown) => {
    logs.push(String(line));
  };
  try {
    const response = await handler({
      rawPath: "/health",
      headers: { "postgres://user:secret@db.internal/app": "1" },
      requestContext: { http: { method: "GET" } },
    });
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.headers, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    assert.equal(response.body, JSON.stringify({ code: "SERVICE_DOWN" }));
  } finally {
    console.error = original;
  }
  const logged = logs.join("\n");
  assert.match(logged, /handler_failed/);
  assert.doesNotMatch(logged, /user:secret/);
});

test("a base64 json body is decoded for the function url", async () => {
  const response = await handler({
    rawPath: "/template-generator/generate",
    headers: { "content-type": "application/json" },
    requestContext: { http: { method: "POST" } },
    isBase64Encoded: true,
    body: Buffer.from("{}").toString("base64"),
  });
  assert.equal(response.statusCode, 401);
  assert.match(response.body, /AUTH_REQUIRED/);
});

test("the migrate handler applies every packaged migration and is safe to run again", async () => {
  try {
    const first = await migrate();
    const second = await migrate();
    assert.deepEqual(second, first);
    assert.ok(first.migrations.includes("001_init.sql"));
    const applied = await getPool(getConfig().databaseUrl).query("SELECT id FROM schema_migrations ORDER BY id");
    assert.deepEqual(
      applied.rows.map((row: { id: string }) => row.id),
      first.migrations,
    );
  } finally {
    await closePool();
  }
});
