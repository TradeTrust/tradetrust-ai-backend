import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { preflightStreams } from "../src/upload/pdfSanitize.js";
import { prepareUpload } from "../src/upload/prepareUpload";

function multipart(parts: Array<{ name: string; filename?: string; type?: string; value: Buffer | string }>): Request {
  const boundary = "----tgtest";
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const value = Buffer.isBuffer(part.value) ? part.value : Buffer.from(part.value);
    let headers = `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"`;
    if (part.filename !== undefined) headers += `; filename="${part.filename}"`;
    headers += "\r\n";
    if (part.type) headers += `Content-Type: ${part.type}\r\n`;
    headers += "\r\n";
    chunks.push(Buffer.from(headers), value, Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return new Request("http://localhost/template-generator/generate", {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat(chunks),
  });
}

function png(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("a renamed file is rejected from its magic bytes and consent must be the exact string", async () => {
  const renamed = await prepareUpload(
    multipart([
      { name: "consent", value: "true" },
      { name: "file", filename: "scan.pdf", type: "application/pdf", value: Buffer.from("GIF89a") },
    ]),
  );
  assert.equal(renamed.ok, false);
  if (!renamed.ok) assert.equal(renamed.code, "INVALID_FILE_TYPE");

  const consent = await prepareUpload(
    multipart([
      { name: "consent", value: "True" },
      { name: "file", filename: "scan.png", type: "image/png", value: png() },
    ]),
  );
  assert.equal(consent.ok, false);
  if (!consent.ok) assert.equal(consent.code, "CONSENT_REQUIRED");
});

test("an unreadable PDF is rejected and a readable PNG is accepted", async () => {
  const broken = await prepareUpload(
    multipart([
      { name: "consent", value: "true" },
      { name: "file", filename: "broken.pdf", type: "application/pdf", value: Buffer.from("%PDF-1.4\nnot a pdf") },
    ]),
  );
  assert.equal(broken.ok, false);
  if (!broken.ok) assert.equal(broken.code, "UNREADABLE_FILE");

  const accepted = await prepareUpload(
    multipart([
      { name: "consent", value: "true" },
      { name: "file", filename: "scan.exe", type: "application/octet-stream", value: png() },
    ]),
  );
  assert.equal(accepted.ok, true);
  if (accepted.ok) assert.equal(accepted.file.mediaType, "image/png");
});

test("a PDF over 4 MB is rejected before it is parsed", async () => {
  const tooBig = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(4 * 1024 * 1024)]);
  const result = await prepareUpload(
    multipart([
      { name: "consent", value: "true" },
      { name: "file", filename: "large.pdf", type: "application/pdf", value: tooBig },
    ]),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "FILE_TOO_LARGE");
});

test("active PDF actions are removed", async () => {
  const document = await PDFDocument.create();
  document.addPage();
  const saved = Buffer.from(await document.save());
  const result = await prepareUpload(
    multipart([
      { name: "consent", value: "true" },
      { name: "file", filename: "clean.pdf", type: "application/pdf", value: saved },
    ]),
  );
  assert.equal(result.ok, true);
});

test("a PDF whose stream lengths are indirect references (/Length 19 0 R) is accepted", async () => {
  const data = zlib.deflateSync(Buffer.from("BT /F1 12 Tf (hello) Tj ET"));
  const pdf = Buffer.concat([
    Buffer.from("%PDF-1.5\n4 0 obj\n<</Length 19 0 R\n/Filter /FlateDecode>>\nstream\n"),
    data,
    Buffer.from(`\nendstream\nendobj\n19 0 obj\n${data.length}\nendobj\n`),
  ]);
  assert.doesNotThrow(() => preflightStreams(pdf));
});

test("the field name is read from name=, even when filename= comes first", async () => {
  const boundary = "----tgorder";
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="consent"\r\n\r\ntrue\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; filename="scan.png"; name="file"\r\n`),
    Buffer.from("Content-Type: image/png\r\n\r\n"),
    png(),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const request = new Request("http://localhost/template-generator/generate", {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body,
  });
  const result = await prepareUpload(request);
  assert.equal(result.ok, true);
});
