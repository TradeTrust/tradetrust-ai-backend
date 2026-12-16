import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { rememberToken } from "../src/replay";

function fakePool(): Pool {
  const seen = new Set<string>();
  const client = {
    query: async (sql: string, params?: unknown[]) => {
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
  return { connect: async () => client } as unknown as Pool;
}

test("equivalent signature encodings share one replay identity", async () => {
  const header = "eyJhbGciOiJIUzI1NiJ9";
  const payload = "eyJzdWIiOiJ1c2VyIn0";
  const signature = Buffer.from([0xfb, 0xff, 0xef]).toString("base64url");
  const standard = Buffer.from([0xfb, 0xff, 0xef]).toString("base64").replace(/=+$/, "");
  const token = `${header}.${payload}.${signature}`;
  const pool = fakePool();
  const exp = Math.floor(Date.now() / 1000) + 60;
  assert.notEqual(signature, standard);
  assert.equal(await rememberToken(pool, token, exp), true);
  assert.equal(await rememberToken(pool, `${header}.${payload}.${signature}=`, exp), false);
  assert.equal(await rememberToken(pool, `${header}.${payload}.${standard}`, exp), false);
  assert.equal(await rememberToken(pool, `${header}=.${payload}.${signature}`, exp), true);
});
