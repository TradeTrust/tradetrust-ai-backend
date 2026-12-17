import { createHash, randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { Pool } from "pg";
import type { Identity } from "./auth";
import { withClient } from "./db";

export const SESSION_ISSUER = "https://tradetrust.ai/session";

const issuedSessions = new WeakMap<Request, string>();

export function keepSession(request: Request, token: string): void {
  issuedSessions.set(request, token);
}

export function issuedSession(request: Request): string | undefined {
  return issuedSessions.get(request);
}

/** Header and payload stay byte-for-byte. Only the signature is folded into canonical base64url. */
function replayToken(token: string): string {
  const parts = token.split(".");
  if (parts.length !== 3) return token;
  return `${parts[0]}.${parts[1]}.${Buffer.from(parts[2], "base64url").toString("base64url")}`;
}

/** True the first time this token is presented. Equivalent signature encodings share one hash. */
export async function rememberToken(pool: Pool, token: string, expiresAtEpoch: number): Promise<boolean> {
  const hash = createHash("sha256").update(replayToken(token)).digest("hex");
  return withClient(pool, async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("DELETE FROM presented_tokens WHERE expires_at <= now()");
      const inserted = await client.query(
        `INSERT INTO presented_tokens (token_hash, expires_at)
         VALUES ($1, to_timestamp($2))
         ON CONFLICT (token_hash) DO NOTHING`,
        [hash, expiresAtEpoch],
      );
      await client.query("COMMIT");
      return inserted.rowCount === 1;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

async function loadSessionKey(pool: Pool): Promise<Uint8Array> {
  return withClient(pool, async (client) => {
    const existing = await client.query("SELECT secret FROM session_keys WHERE id = 'signing'");
    if (existing.rowCount && existing.rows[0].secret) return Buffer.from(existing.rows[0].secret as string, "hex");
    const secret = randomBytes(32).toString("hex");
    await client.query("INSERT INTO session_keys (id, secret) VALUES ('signing', $1) ON CONFLICT (id) DO NOTHING", [
      secret,
    ]);
    const stored = await client.query("SELECT secret FROM session_keys WHERE id = 'signing'");
    return Buffer.from(stored.rows[0].secret as string, "hex");
  });
}

const sessionKeys = new WeakMap<Pool, Promise<Uint8Array>>();

/**
 * Read once per pool, so a request does not spend a database round trip on it. A failed read is not kept.
 * The application never changes the key; after replacing it by hand, restart or redeploy the functions.
 */
export function sessionKey(pool: Pool): Promise<Uint8Array> {
  let key = sessionKeys.get(pool);
  if (!key) {
    key = loadSessionKey(pool);
    sessionKeys.set(pool, key);
    key.catch(() => sessionKeys.delete(pool));
  }
  return key;
}

/** The address stays inside this signed token. It is not written to the database. */
export async function signSession(key: Uint8Array, identity: Identity, exp: number, audience: string): Promise<string> {
  const claims: Record<string, unknown> = { email: identity.email, email_verified: true };
  if (identity.hd) claims.hd = identity.hd;
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(SESSION_ISSUER)
    .setAudience(audience)
    .setSubject(identity.sub)
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(key);
}

export async function verifySession(
  token: string,
  key: Uint8Array,
  clientId: string,
): Promise<Record<string, unknown> | null> {
  const { payload } = await jwtVerify(token, key, {
    algorithms: ["HS256"],
    issuer: SESSION_ISSUER,
    audience: clientId,
  });
  return payload as Record<string, unknown>;
}
