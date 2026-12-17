import { Pool } from "pg";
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

export async function handleQuota(request: Request, app: App): Promise<Response> {
  if (request.method !== "GET") return error("METHOD_NOT_ALLOWED");
  const identity = await identityOrReject(request, app);
  if (identity instanceof Response) return identity;
  return withClient(app.pool, async (client) => {
    const userId = await findOrCreateUser(client, identity);
    const rules = await loadRules(client);
    const developer = developerAccess(rules, identity);
    if (developer) await retainDeveloper(client, userId);
    const limit = limitFor(rules, identity, app.config.dailyAttempts);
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

async function finish(app: App, generationId: string, started: number, result: AiResult): Promise<Response> {
  const durationMs = Date.now() - started;
  if (result.ok) {
    await withClient(app.pool, (client) =>
      settleAttempt(client, {
        generationId,
        status: "success",
        outcome: "success",
        cost: result.costUsd ?? app.config.estimatedMaxCostUsd,
        durationMs,
      }),
    );
    return json(200, { ...result.output, attemptsRemaining: undefined });
  }
  if (!result.called) {
    await withClient(app.pool, (client) =>
      settleAttempt(client, { generationId, status: "released", outcome: result.code, cost: null, durationMs }),
    );
    return error(result.code);
  }
  await withClient(app.pool, (client) =>
    settleAttempt(client, {
      generationId,
      status: "failed",
      outcome: result.code,
      cost: result.costUsd ?? app.config.estimatedMaxCostUsd,
      durationMs,
    }),
  );
  return error(result.code);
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
  await withClient(app.pool, async (client) => {
    const userId = await findOrCreateUser(client, identity);
    const rules = await loadRules(client);
    if (developerAccess(rules, identity)) await retainDeveloper(client, userId);
  });
  if (app.config.aiCreditExhausted) return error("CREDIT_EXHAUSTED");
  if (!app.config.aiEnabled || !app.ai) return error("SERVICE_DOWN");

  const reserved = await withClient(app.pool, async (client) => {
    const userId = await findOrCreateUser(client, identity);
    const rules = await loadRules(client);
    const developer = developerAccess(rules, identity);
    if (developer) await retainDeveloper(client, userId);
    const limit = limitFor(rules, identity, app.config.dailyAttempts);
    const reservation = await reserveAttempt(client, {
      userId,
      day: sgtDay(),
      limit,
      estimate: app.config.estimatedMaxCostUsd,
      ceiling: app.config.spendCeilingUsd,
      staleHoldSeconds: app.config.staleHoldSeconds,
      unlimited: developer,
    });
    return { userId, limit, unlimited: developer, reservation };
  });
  if (!reserved.reservation.ok) {
    log("reserve_rejected", { userId: reserved.userId, code: reserved.reservation.code });
    return error(reserved.reservation.code);
  }

  const started = Date.now();
  let result: AiResult;
  try {
    result = await app.ai.generate(prepared.file);
  } catch {
    result = { ok: false, called: false, code: "SERVICE_DOWN" };
  }
  const response = await finish(app, reserved.reservation.generationId, started, result);
  if (response.ok) {
    const used = await withClient(app.pool, (client) => attemptsUsed(client, reserved.userId, sgtDay()));
    const body = (await response.json()) as Record<string, unknown>;
    delete body.attemptsRemaining;
    log("generated", { userId: reserved.userId });
    return json(200, {
      ...body,
      unlimited: reserved.unlimited,
      attemptsRemaining: reserved.unlimited ? 1 : Math.max(0, reserved.limit - used),
    });
  }
  log("generate_failed", { userId: reserved.userId });
  return response;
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
