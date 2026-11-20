import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import { Config } from "./config";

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

/** Verifies a Google ID token. Dev and CI may also accept an HS256 test token. */
export async function verifyIdentity(request: Request, config: Config): Promise<Identity | null> {
  const token = bearer(request);
  if (!token || config.googleClientIds.length === 0) return null;
  try {
    const header = decodeProtectedHeader(token);
    if (config.allowTestTokens && header.alg === "HS256") {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(config.testTokenKey), {
        algorithms: ["HS256"],
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: config.googleClientIds,
      });
      return identityFromPayload(payload as Record<string, unknown>, config.googleClientIds);
    }
    const { payload } = await jwtVerify(token, googleKeys, {
      algorithms: ["RS256"],
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: config.googleClientIds,
    });
    return identityFromPayload(payload as Record<string, unknown>, config.googleClientIds);
  } catch {
    return null;
  }
}
