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

function anyPreviewHost(values: Array<string | null>): boolean {
  return values.some((value) =>
    (value || "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .some((part) => netlifyPreviewHost(part)),
  );
}

/**
 * A deploy preview is unlimited in two cases:
 * the browser calls the API from a deploy-preview page (Origin or Referer),
 * or a trusted proxy forwards that host with the shared secret.
 * An X-Forwarded-Host on its own is not enough.
 */
export function fromNetlifyPreview(request: Request, proxySecret = ""): boolean {
  const trusted = sameSecret(request.headers.get("x-trusted-proxy") || "", proxySecret);
  if (trusted && anyPreviewHost([request.headers.get("x-forwarded-host")])) return true;
  return anyPreviewHost([request.headers.get("origin"), request.headers.get("referer")]);
}
