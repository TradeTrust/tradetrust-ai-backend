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
 * True when a configured trusted proxy vouches for a Netlify deploy-preview host.
 * Origin, Referer, and an unvalidated X-Forwarded-Host do not grant the preview exemption.
 */
export function fromNetlifyPreview(request: Request, proxySecret = ""): boolean {
  if (!sameSecret(request.headers.get("x-trusted-proxy") || "", proxySecret)) return false;
  const forwarded = request.headers.get("x-forwarded-host") || "";
  return forwarded.split(",").some((part) => netlifyPreviewHost(part));
}
