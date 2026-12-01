import { createRemoteJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify } from "jose";
import { Pool } from "pg";
import { Config } from "./config";
import { keepSession, rememberToken, SESSION_ISSUER, sessionKey, signSession, verifySession } from "./replay";

export { issuedSession } from "./replay";

export type Identity = {
  sub: string;
  email: string;
  hd?: string;
};

const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1] : null;
}

function identityFromPayload(payload: Record<string, unknown>, clientIds: string[]): Identity | null {
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  const email = typeof payload.email === "string" ? payload.email : "";
  const verified = payload.email_verified === true || payload.email_verified === "true";
  const audience = payload.aud;
  const audiences = Array.isArray(audience) ? audience : [audience];
  const audienceOk = clientIds.length === 0 || audiences.some((value) => clientIds.includes(String(value)));
  if (!verified || !audienceOk || !email || !/^[\x21-\x7E]{1,255}$/.test(sub)) return null;
  const hd = typeof payload.hd === "string" ? payload.hd : undefined;
  return { sub, email, hd };
}

/**
 * Signs the session before the Google token is stored.
 * A signing failure throws and leaves the credential unused. A duplicate token returns false and is not attached.
 */
export async function rememberSignedSession(
  request: Request,
  token: string,
  identity: Identity,
  exp: number,
  audience: string,
  pool: Pool,
): Promise<boolean> {
  const session = await signSession(await sessionKey(pool), identity, exp, audience);
  if (!(await rememberToken(pool, token, exp))) return false;
  keepSession(request, session);
  return true;
}

/** Verifies a Google ID token. Dev and CI may also accept an HS256 test token. A Google token is accepted once; the response carries a session token for the rest of its lifetime. */
export async function verifyIdentity(request: Request, config: Config, pool?: Pool): Promise<Identity | null> {
  const token = bearer(request);
  if (!token || config.googleClientIds.length === 0) return null;
  try {
    const header = decodeProtectedHeader(token);
    if (header.alg === "HS256") {
      const issuer = decodeJwt(token).iss;
      if (issuer === SESSION_ISSUER) {
        if (!pool) return null;
        const payload = await verifySession(token, await sessionKey(pool), config.googleClientIds);
        return payload ? identityFromPayload(payload, config.googleClientIds) : null;
      }
      if (config.allowTestTokens) {
        const { payload } = await jwtVerify(token, new TextEncoder().encode(config.testTokenKey), {
          algorithms: ["HS256"],
          issuer: ["https://accounts.google.com", "accounts.google.com"],
          audience: config.googleClientIds,
        });
        return identityFromPayload(payload as Record<string, unknown>, config.googleClientIds);
      }
      return null;
    }
    const { payload } = await jwtVerify(token, googleKeys, {
      algorithms: ["RS256"],
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: config.googleClientIds,
    });
    const identity = identityFromPayload(payload as Record<string, unknown>, config.googleClientIds);
    if (!identity || typeof payload.exp !== "number" || !pool) return identity;
    if (!(await rememberSignedSession(request, token, identity, payload.exp, config.googleClientIds[0], pool))) {
      return null;
    }
    return identity;
  } catch {
    return null;
  }
}
