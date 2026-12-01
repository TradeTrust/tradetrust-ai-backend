import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { Identity, rememberSignedSession } from "../src/auth";
import { issuedSession } from "../src/replay";

const identity: Identity = { sub: "user-1", email: "user@example.com" };
const exp = Math.floor(Date.now() / 1000) + 600;

function fakePool(failSigning = false): Pool & { presented: number } {
  const seen = new Set<string>();
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("session_keys")) {
        if (failSigning) throw new Error("signing unavailable");
        if (sql.startsWith("SELECT")) return { rowCount: 1, rows: [{ secret: "ab".repeat(32) }] };
        return { rowCount: 1, rows: [] };
      }
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rowCount: 0, rows: [] };
      if (sql.includes("DELETE FROM presented_tokens")) return { rowCount: 0, rows: [] };
      if (sql.includes("INSERT INTO presented_tokens")) {
        const hash = String(params?.[0]);
        if (seen.has(hash)) return { rowCount: 0, rows: [] };
        seen.add(hash);
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`unexpected sql ${sql}`);
    },
    release: () => undefined,
  };
  return {
    connect: async () => client,
    get presented() {
      return seen.size;
    },
  } as unknown as Pool & { presented: number };
}

test("a signing failure does not consume the Google token", async () => {
  const pool = fakePool(true);
  const request = new Request("http://localhost/template-generator");
  await assert.rejects(() => rememberSignedSession(request, "google-token", identity, exp, "test-client", pool));
  assert.equal(pool.presented, 0);
  assert.equal(issuedSession(request), undefined);
});

test("a duplicate Google token is rejected and does not attach a session", async () => {
  const pool = fakePool();
  const first = new Request("http://localhost/template-generator");
  const second = new Request("http://localhost/template-generator");
  assert.equal(await rememberSignedSession(first, "google-token", identity, exp, "test-client", pool), true);
  assert.equal(typeof issuedSession(first), "string");
  assert.equal(await rememberSignedSession(second, "google-token", identity, exp, "test-client", pool), false);
  assert.equal(issuedSession(second), undefined);
  assert.equal(pool.presented, 1);
});
