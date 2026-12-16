import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { Pool } from "pg";
import { migrate, poolOptions } from "../src/db";

test("a remote sslmode=require url keeps certificate checks and does not pass sslmode through", () => {
  const options = poolOptions(
    "postgres://tradetrust:secret@tradetrust-database.example.ap-southeast-1.rds.amazonaws.com:5432/tradetrust?sslmode=require",
    true,
  );
  assert.equal(options.max, 1);
  assert.equal(String(options.connectionString).includes("sslmode"), false);
  assert.equal(typeof options.ssl, "object");
  assert.equal(options.ssl && "rejectUnauthorized" in options.ssl && options.ssl.rejectUnauthorized, true);
  assert.match(String(options.ssl && "ca" in options.ssl ? options.ssl.ca : ""), /BEGIN CERTIFICATE/);
});

test("the local database does not use tls", () => {
  const options = poolOptions(
    "postgres://template_generator:template_generator@localhost:54329/template_generator",
    false,
  );
  assert.equal(options.ssl, undefined);
  assert.equal(options.max, 10);
});

test("an empty-host unix socket url stays local", () => {
  const options = poolOptions(
    "postgres://template_generator:secret@/template_generator?host=/var/run/postgresql",
    false,
  );
  assert.equal(options.ssl, undefined);
  assert.match(String(options.connectionString), /@\//);
  assert.match(String(options.connectionString), /host=\/var\/run\/postgresql/);
});

test("tls follows the host query parameter and an explicit sslmode", () => {
  const overridden = poolOptions("postgres://user:pass@localhost:5432/db?host=db.example.com", false);
  assert.equal(typeof overridden.ssl, "object");
  const local = poolOptions("postgres://user:pass@db.example.com:5432/db?host=127.0.0.1", false);
  assert.equal(local.ssl, undefined);
  const required = poolOptions("postgres://user:pass@localhost:5432/db?sslmode=require", false);
  assert.equal(typeof required.ssl, "object");
  assert.equal(String(required.connectionString).includes("sslmode"), false);
});

test("an unlock failure destroys the client and keeps the migration error", async () => {
  const directory = mkdtempSync(`${tmpdir()}/migrations-`);
  let released: Error | boolean | undefined;
  const client = {
    query: async (sql: string) => {
      if (sql.includes("CREATE TABLE")) throw new Error("migration failed");
      if (sql.includes("pg_advisory_unlock")) throw new Error("unlock failed");
      return { rowCount: 1, rows: [] };
    },
    release(error?: Error | boolean) {
      released = error;
    },
  };
  const pool = { connect: async () => client } as unknown as Pool;
  await assert.rejects(() => migrate(pool, directory), /migration failed/);
  assert.equal(released instanceof Error, true);
  assert.match(released instanceof Error ? released.message : "", /unlock failed/);
});
