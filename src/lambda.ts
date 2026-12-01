import { getConfig } from "./config";
import { getPool } from "./db";
import { createOpenRouterClient } from "./openrouter";
import { App, handleAnonymise, logServiceFailure, route } from "./service";

type HeaderValue = string | undefined;

/** Function URL payload format 2.0. The body is base64 when the browser sends a file. */
export type FunctionUrlEvent = {
  rawPath?: string;
  headers?: Record<string, HeaderValue>;
  requestContext?: { http?: { method?: string } };
  body?: string | null;
  isBase64Encoded?: boolean;
};

export type FunctionUrlResult = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
};

function application(): App {
  const config = getConfig();
  const ai = config.aiEnabled ? createOpenRouterClient(config) : undefined;
  return { pool: getPool(config.databaseUrl), config, ai };
}

/** One Function URL serves health, quota, and generate. */
function result(response: Response, body: string): FunctionUrlResult {
  const headersOut: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headersOut[key] = value;
  });
  return { statusCode: response.status, headers: headersOut, body };
}

export async function handler(event: FunctionUrlEvent): Promise<FunctionUrlResult> {
  try {
    const method = event.requestContext?.http?.method || "GET";
    const headers = new Headers();
    for (const [key, value] of Object.entries(event.headers || {})) {
      if (value) headers.set(key, value);
    }
    let body: Buffer | undefined;
    if (method !== "GET" && method !== "HEAD" && event.body) {
      body = event.isBase64Encoded ? Buffer.from(event.body, "base64") : Buffer.from(event.body);
    }
    const request = new Request(`https://api.local${event.rawPath || "/"}`, {
      method,
      headers,
      body: body ? new Uint8Array(body) : undefined,
    });
    const response = await route(request, application());
    return result(response, await response.text());
  } catch (error) {
    logServiceFailure(error);
    return {
      statusCode: 500,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify({ code: "SERVICE_DOWN" }),
    };
  }
}

/** Daily EventBridge handler. Clears google_sub 90 days after last activity and keeps generation rows. */
export async function anonymise(): Promise<{ cleared: number }> {
  const cleared = await handleAnonymise(application());
  console.info(JSON.stringify({ event: "anonymise", cleared }));
  return { cleared };
}
