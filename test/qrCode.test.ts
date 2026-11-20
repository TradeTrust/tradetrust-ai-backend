import assert from "node:assert/strict";
import test from "node:test";
import QRCode from "qrcode";
import { placeQrCodes, readQrPayloads } from "../src/qrCode";

const PAYLOAD = "https://ref.tradetrust.io/verify?q=certificate-of-origin";

test("a drawn QR placeholder is replaced with a code for the scanned payload", async () => {
  const html = '<div class="qrbox"><div class="qr">▣</div><div class="scan">Scan</div></div>';
  const next = await placeQrCodes(html, [PAYLOAD]);
  assert.equal(next.includes("▣"), false);
  assert.match(next, /<svg\b/);
  assert.match(next, /class="scan"/);
  assert.equal(await placeQrCodes(html, []), html);
});

test("a generated QR image reads back as the same payload", async () => {
  const png = await QRCode.toBuffer(PAYLOAD, { type: "png", margin: 1, width: 240, errorCorrectionLevel: "M" });
  assert.deepEqual(await readQrPayloads([png]), [PAYLOAD]);
});
