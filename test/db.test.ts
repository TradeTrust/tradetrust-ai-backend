import assert from "node:assert/strict";
import test from "node:test";
import { poolOptions } from "../src/db";

test("a remote sslmode=require url keeps certificate checks and does not pass sslmode through", () => {
  const options = poolOptions(
    "postgres://tradetrust:secret@tradetrust-database.example.ap-southeast-1.rds.amazonaws.com:5432/tradetrust?sslmode=require",
    true,
  );
  assert.equal(options.max, 1);
  assert.equal(String(options.connectionString).includes("sslmode"), false);
  assert.deepEqual(options.ssl, { rejectUnauthorized: true });
});

test("the local database does not use tls", () => {
  const options = poolOptions("postgres://template_generator:template_generator@localhost:54329/template_generator", false);
  assert.equal(options.ssl, undefined);
  assert.equal(options.max, 10);
});
