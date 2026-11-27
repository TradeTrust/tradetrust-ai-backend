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

/** True the first time this exact token is presented. The hash is stored, not the token or the email. */
export async function rememberToken(pool: Pool, token: string, expiresAtEpoch: number): Promise<boolean> {
  const hash = createHash("sha256").update(token).digest("hex");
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

export async function sessionKey(pool: Pool): Promise<Uint8Array> {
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
  clientIds: string[],
): Promise<Record<string, unknown> | null> {
  const { payload } = await jwtVerify(token, key, {
    algorithms: ["HS256"],
    issuer: SESSION_ISSUER,
    audience: clientIds,
  });
  return payload as Record<string, unknown>;
}
