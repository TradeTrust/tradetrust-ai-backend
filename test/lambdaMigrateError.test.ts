import assert from "node:assert/strict";
import test from "node:test";
import { closePool } from "../src/db";
import { migrate } from "../src/lambda";

// A database that does not exist on the local server, so the connection fails with a known Postgres code.
const local = new URL(
  process.env.DATABASE_URL || "postgres://template_generator:template_generator@localhost:54329/template_generator",
);
local.pathname = "/database_that_does_not_exist";
process.env.DATABASE_URL = local.toString();
process.env.DATABASE_SECRET_ARN = "";

test("a failed migration reports the Postgres code and message, without the database URL", async () => {
  try {
    await assert.rejects(migrate(), (error: Error) => {
      assert.match(error.message, /^migration failed: 3D000 /);
      assert.match(error.message, /database_that_does_not_exist/);
      if (local.password) {
        assert.equal(error.message.includes(local.password), false);
      }
      assert.equal(error.message.includes("postgres://"), false);
      return true;
    });
  } finally {
    await closePool();
  }
});
