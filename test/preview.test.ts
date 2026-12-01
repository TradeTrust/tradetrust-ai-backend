import assert from "node:assert/strict";
import test from "node:test";
import { fromNetlifyPreview, netlifyPreviewHost } from "../src/preview";

test("only a netlify deploy-preview host skips the personal daily limit", () => {
  assert.equal(netlifyPreviewHost("https://deploy-preview-1160--tradetrust-dev.netlify.app"), true);
  assert.equal(netlifyPreviewHost("deploy-preview-9--tradetrust-dev.netlify.app"), true);
  assert.equal(netlifyPreviewHost("https://dev.tradetrust.io"), false);
  assert.equal(netlifyPreviewHost("https://ref.tradetrust.io"), false);
  assert.equal(netlifyPreviewHost("https://tradetrust-dev.netlify.app"), false);
  assert.equal(netlifyPreviewHost("https://evil.netlify.app"), false);
  const forwarded = new Request("http://localhost/template-generator/quota", {
    headers: { "x-forwarded-host": "deploy-preview-1160--tradetrust-dev.netlify.app" },
  });
  assert.equal(fromNetlifyPreview(forwarded), true);
  const production = new Request("http://localhost/template-generator/quota", {
    headers: { origin: "https://dev.tradetrust.io" },
  });
  assert.equal(fromNetlifyPreview(production), false);
});
