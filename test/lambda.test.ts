import assert from "node:assert/strict";
import test from "node:test";
import { handler } from "../src/lambda";

test("the function url handler answers health without calling the model", async () => {
  const response = await handler({
    rawPath: "/health",
    headers: {},
    requestContext: { http: { method: "GET" } },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, JSON.stringify({ ok: true }));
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
