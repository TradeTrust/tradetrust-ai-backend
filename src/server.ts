import http from "node:http";
import { getConfig } from "./config";
import { getPool, migrate } from "./db";
import { createOpenRouterClient } from "./openrouter";
import { netlifyPreviewHost } from "./preview";
import { App, route } from "./service";
import { MAX_REQUEST_BYTES } from "./upload/limits";

function headersFrom(incoming: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(incoming)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(", "));
  }
  return headers;
}

export function createServer(app: App): http.Server {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const allowOrigin = origin && (app.config.corsOrigins.includes(origin) || netlifyPreviewHost(origin)) ? origin : "";
    if (allowOrigin) {
      res.setHeader("access-control-allow-origin", allowOrigin);
      res.setHeader("access-control-allow-headers", "authorization, content-type");
      res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
      res.setHeader("access-control-expose-headers", "x-session-token");
      res.setHeader("vary", "origin");
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > MAX_REQUEST_BYTES) {
        tooLarge = true;
        break;
      }
      chunks.push(buffer);
    }
    if (tooLarge) {
      res.writeHead(413, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ code: "FILE_TOO_LARGE" }));
      req.destroy();
      return;
    }

    const method = req.method || "GET";
    const request = new Request(`http://${req.headers.host || "localhost"}${req.url || "/"}`, {
      method,
      headers: headersFrom(req.headers),
      body: method === "GET" || method === "HEAD" ? undefined : new Uint8Array(Buffer.concat(chunks)),
    });
    const response = await route(request, app);
    const headersOut: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headersOut[key] = value;
    });
    if (allowOrigin) headersOut["access-control-allow-origin"] = allowOrigin;
    res.writeHead(response.status, headersOut);
    res.end(Buffer.from(await response.arrayBuffer()));
  });
}

async function main(): Promise<void> {
  const config = getConfig();
  const pool = getPool(config.databaseUrl);
  await migrate(pool);
  const ai = config.aiEnabled ? createOpenRouterClient(config) : undefined;
  const server = createServer({ pool, config, ai });
  server.listen(config.port, () => {
    console.info(JSON.stringify({ event: "listening", port: config.port }));
  });
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "server failed");
    process.exit(1);
  });
}
