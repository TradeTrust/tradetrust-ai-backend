import { getConfig } from "./config";
import { getPool } from "./db";
import { App, handleAnonymise, handleQuota } from "./service";

type HeaderValue = string | undefined;
type QuotaEvent = {
  headers?: Record<string, HeaderValue>;
  requestContext?: { http?: { method?: string } };
};

function application(): App {
  const config = getConfig();
  return { pool: getPool(config.databaseUrl), config };
}

/** API Gateway HTTP API handler. Quota responses are small, so this fits a Lambda event. */
export async function quota(event: QuotaEvent): Promise<{ statusCode: number; headers: Record<string, string>; body: string }> {
  const headers = new Headers();
  for (const [key, value] of Object.entries(event.headers || {})) {
    if (value) headers.set(key, value);
  }
  const request = new Request("https://api.local/template-generator/quota", {
    method: event.requestContext?.http?.method || "GET",
    headers,
  });
  const response = await handleQuota(request, application());
  return {
    statusCode: response.status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: await response.text(),
  };
}

/** Daily EventBridge handler. Clears google_sub 90 days after last activity and keeps generation rows. */
export async function anonymise(): Promise<{ cleared: number }> {
  const cleared = await handleAnonymise(application());
  console.info(JSON.stringify({ event: "anonymise", cleared }));
  return { cleared };
}
