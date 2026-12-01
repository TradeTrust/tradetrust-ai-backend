import assert from "node:assert/strict";
import test from "node:test";
import { fromNetlifyPreview, netlifyPreviewHost } from "../src/preview";

test("a netlify deploy preview page or a trusted proxy skips the personal daily limit", () => {
  assert.equal(netlifyPreviewHost("https://deploy-preview-1160--tradetrust-dev.netlify.app"), true);
  assert.equal(netlifyPreviewHost("deploy-preview-9--tradetrust-dev.netlify.app"), true);
  assert.equal(netlifyPreviewHost("https://dev.tradetrust.io"), false);
  assert.equal(netlifyPreviewHost("https://ref.tradetrust.io"), false);
  assert.equal(netlifyPreviewHost("https://tradetrust-dev.netlify.app"), false);
  assert.equal(netlifyPreviewHost("https://evil.netlify.app"), false);
  const secret = "proxy-secret";
  const previewHost = "deploy-preview-1160--tradetrust-dev.netlify.app";
  const forwarded = new Request("http://localhost/template-generator/quota", {
    headers: { "x-forwarded-host": previewHost, "x-trusted-proxy": secret },
  });
  assert.equal(fromNetlifyPreview(forwarded, secret), true);
  const browser = new Request("http://localhost/template-generator/quota", {
    headers: {
      origin: `https://${previewHost}`,
      referer: `https://${previewHost}/ai-template-generator`,
    },
  });
  assert.equal(fromNetlifyPreview(browser, secret), true);
  const forwardedOnly = new Request("http://localhost/template-generator/quota", {
    headers: { "x-forwarded-host": previewHost },
  });
  assert.equal(fromNetlifyPreview(forwardedOnly, secret), false);
  assert.equal(fromNetlifyPreview(forwarded), false);
  const production = new Request("http://localhost/template-generator/quota", {
    headers: { "x-forwarded-host": "dev.tradetrust.io", "x-trusted-proxy": secret },
  });
  assert.equal(fromNetlifyPreview(production, secret), false);
});
