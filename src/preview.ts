const PREVIEW_HOST = /^deploy-preview-\d+--[a-z0-9-]+\.netlify\.app$/;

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

/** True when the browser page is a Netlify deploy preview. Production hosts are not. */
export function fromNetlifyPreview(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-host") || "";
  const candidates = [request.headers.get("origin") || "", request.headers.get("referer") || "", forwarded];
  return candidates.some((value) => value.split(",").some((part) => netlifyPreviewHost(part)));
}
