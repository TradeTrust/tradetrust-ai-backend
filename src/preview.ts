import { timingSafeEqual } from "node:crypto";

const PREVIEW_HOST = /^deploy-preview-\d+--[a-z0-9-]+\.netlify\.app$/;

function sameSecret(presented: string, expected: string): boolean {
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  if (right.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** A Netlify deploy-preview hostname, with or without a scheme. */
export function netlifyPreviewHost(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return false;
  let host: string;
  if (trimmed.includes("://")) {
    try {
      host = new URL(trimmed).host;
    } catch {
      return false;
    }
  } else {
    host = trimmed.split("/")[0];
  }
  return PREVIEW_HOST.test(host.split(":")[0]);
}

/**
 * True when a configured trusted proxy replaced X-Forwarded-Host with one deploy-preview host.
 * Origin, Referer, and a list that still contains a client-supplied host do not qualify.
 */
export function fromNetlifyPreview(request: Request, proxySecret = ""): boolean {
  if (!sameSecret(request.headers.get("x-trusted-proxy") || "", proxySecret)) return false;
  const forwarded = (request.headers.get("x-forwarded-host") || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return forwarded.length === 1 && netlifyPreviewHost(forwarded[0]);
}
