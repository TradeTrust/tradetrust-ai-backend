import { Pool, PoolClient } from "pg";
import { AiClient, AiResult } from "./ai";
import { Identity, issuedSession, verifyIdentity } from "./auth";
import { Config } from "./config";
import { withClient } from "./db";
import { nextSgtMidnight, sgtDay } from "./sgt";
import { prepareUpload } from "./upload/prepareUpload";
import {
  anonymiseExpired,
  attemptsUsed,
  findOrCreateUser,
  developerAccess,
  limitFor,
  retainDeveloper,
  loadRules,
  reserveAttempt,
  settleAttempt,
  usageSnapshot,
} from "./usage";

export type App = {
  pool: Pool;
  config: Config;
  ai?: AiClient;
};

const ERROR_STATUS: Record<string, number> = {
  AUTH_REQUIRED: 401,
  CONSENT_REQUIRED: 400,
  INVALID_FILE_TYPE: 415,
  FILE_TOO_LARGE: 413,
  UNREADABLE_FILE: 422,
  RATE_LIMITED: 429,
  DAILY_LIMIT_REACHED: 503,
  CREDIT_EXHAUSTED: 503,
  SERVICE_DOWN: 503,
  AI_TIMEOUT: 504,
  AI_INVALID_OUTPUT: 502,
  NOT_A_DOCUMENT: 422,
  METHOD_NOT_ALLOWED: 405,
};

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function error(code: string): Response {
  return json(ERROR_STATUS[code] || 500, { code });
}

function log(event: string, fields: { userId?: string; code?: string }): void {
  console.info(JSON.stringify({ event, ...fields }));
}

function redacted(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "postgres://[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted-token]")
    .slice(0, 500);
}

/** Error code and message with tokens, addresses, and database URLs removed. Safe to show in a deploy log. */
export function describeFailure(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? redacted(error.message) : "";
  return typeof code === "string" && code ? `${code} ${message}` : message;
}

/** Server log for an unexpected failure. Tokens, addresses, and database URLs are removed. */
export function logServiceFailure(error: unknown): void {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? redacted(error.message) : "";
  console.error(JSON.stringify({ event: "handler_failed", name, message }));
}

async function identityOrReject(request: Request, app: App): Promise<Identity | Response> {
  const identity = await verifyIdentity(request, app.config, app.pool);
  if (!identity) return error("AUTH_REQUIRED");
  return identity;
}

type Account = { userId: string; limit: number; developer: boolean };

/** Finds or creates the user, applies role rules, and keeps a developer's account id. */
async function account(client: PoolClient, identity: Identity, app: App): Promise<Account> {
  const userId = await findOrCreateUser(client, identity);
  const rules = await loadRules(client);
  const developer = developerAccess(rules, identity);
  if (developer) await retainDeveloper(client, userId);
  return { userId, developer, limit: limitFor(rules, identity, app.config.dailyAttempts) };
}

export async function handleQuota(request: Request, app: App): Promise<Response> {
  if (request.method !== "GET") return error("METHOD_NOT_ALLOWED");
  const identity = await identityOrReject(request, app);
  if (identity instanceof Response) return identity;
  return withClient(app.pool, async (client) => {
    const { userId, limit, developer } = await account(client, identity, app);
    const snapshot = await usageSnapshot(client, {
      userId,
      day: sgtDay(),
      limit,
      ceiling: app.config.spendCeilingUsd,
      creditExhausted: app.config.aiCreditExhausted,
      staleHoldSeconds: app.config.staleHoldSeconds,
      unlimited: developer,
    });
    log("quota", { userId });
    return json(200, {
      attemptsRemaining: snapshot.attemptsRemaining,
      unlimited: developer,
      limit,
      resetsAt: nextSgtMidnight(),
      serviceAvailable: snapshot.serviceAvailable,
      unavailableReason: snapshot.unavailableReason,
    });
  });
}

/** A call that never reached the model releases its hold. One that did is charged its cost, or the estimate. */
function settlement(result: AiResult, generationId: string, durationMs: number, estimate: number) {
  if (result.ok) {
    return {
      generationId,
      status: "success" as const,
      outcome: "success",
      cost: result.costUsd ?? estimate,
      durationMs,
    };
  }
  if (!result.called)
    return { generationId, status: "released" as const, outcome: result.code, cost: null, durationMs };
  return {
    generationId,
    status: "failed" as const,
    outcome: result.code,
    cost: result.costUsd ?? estimate,
    durationMs,
  };
}

export async function handleGenerate(request: Request, app: App): Promise<Response> {
  if (request.method !== "POST") return error("METHOD_NOT_ALLOWED");
  const identity = await identityOrReject(request, app);
  if (identity instanceof Response) return identity;
  const prepared = await prepareUpload(request);
  if (!prepared.ok) {
    log("upload_rejected", { code: prepared.code });
    return error(prepared.code);
  }
  const ai = app.config.aiEnabled && !app.config.aiCreditExhausted ? app.ai : undefined;
  // One connection: the account is recorded (and a developer retained) even when the model is unavailable.
  const { who, reservation } = await withClient(app.pool, async (client) => {
    const who = await account(client, identity, app);
    if (!ai) return { who, reservation: null };
    const reservation = await reserveAttempt(client, {
      userId: who.userId,
      day: sgtDay(),
      limit: who.limit,
      estimate: app.config.estimatedMaxCostUsd,
      ceiling: app.config.spendCeilingUsd,
      staleHoldSeconds: app.config.staleHoldSeconds,
      unlimited: who.developer,
    });
    return { who, reservation };
  });
  if (!ai || !reservation) return error(app.config.aiCreditExhausted ? "CREDIT_EXHAUSTED" : "SERVICE_DOWN");
  if (!reservation.ok) {
    log("reserve_rejected", { userId: who.userId, code: reservation.code });
    return error(reservation.code);
  }

  const started = Date.now();
  let result: AiResult;
  try {
    result = await ai.generate(prepared.file);
  } catch {
    result = { ok: false, called: false, code: "SERVICE_DOWN" };
  }
  const settled = settlement(result, reservation.generationId, Date.now() - started, app.config.estimatedMaxCostUsd);
  const used = await withClient(app.pool, async (client) => {
    await settleAttempt(client, settled);
    return result.ok && !who.developer ? attemptsUsed(client, who.userId, sgtDay()) : 0;
  });
  if (!result.ok) {
    log("generate_failed", { userId: who.userId });
    return error(result.code);
  }
  log("generated", { userId: who.userId });
  return json(200, {
    ...result.output,
    unlimited: who.developer,
    attemptsRemaining: who.developer ? 1 : Math.max(0, who.limit - used),
  });
}

export async function handleAnonymise(app: App): Promise<number> {
  return withClient(app.pool, (client) => anonymiseExpired(client));
}

export async function route(request: Request, app: App): Promise<Response> {
  const path = new URL(request.url).pathname;
  let response: Response;
  try {
    if (request.method === "GET" && path === "/health") response = json(200, { ok: true });
    else if (path === "/template-generator/quota") response = await handleQuota(request, app);
    else if (path === "/template-generator/generate") response = await handleGenerate(request, app);
    else response = json(404, { code: "NOT_FOUND" });
  } catch (error) {
    logServiceFailure(error);
    response = json(500, { code: "SERVICE_DOWN" });
  }
  const session = issuedSession(request);
  if (session) response.headers.set("x-session-token", session);
  return response;
}
