import { MAX_FILE_BYTES, MAX_REQUEST_BYTES, UPLOAD_ERROR_STATUS, UploadErrorCode } from "./limits";
import { sanitizePdfInWorker } from "./pdfWorker";

export type CleanUpload = {
  bytes: Buffer;
  mediaType: "application/pdf" | "image/png" | "image/jpeg";
};

export type PrepareResult = { ok: true; file: CleanUpload } | { ok: false; status: number; code: UploadErrorCode };

const MIME_BY_KIND = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
} as const;

type FileKind = keyof typeof MIME_BY_KIND;

function failure(code: UploadErrorCode): PrepareResult {
  return { ok: false, status: UPLOAD_ERROR_STATUS[code], code };
}

type MultipartPart = { name: string; filename?: string; type: string; value: Buffer };

function parseMultipart(body: Uint8Array, contentType: string): MultipartPart[] {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/.exec(contentType);
  if (!boundaryMatch) return [];
  const boundary = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`);
  const source = Buffer.from(body);
  const parts: MultipartPart[] = [];
  let start = source.indexOf(boundary);
  while (start !== -1) {
    if (source.slice(start + boundary.length, start + boundary.length + 2).toString() === "--") break;
    const next = source.indexOf(boundary, start + boundary.length);
    if (next === -1) break;
    let part = source.slice(start + boundary.length, next);
    if (part.slice(0, 2).toString() === "\r\n") part = part.slice(2);
    if (part.slice(-2).toString() === "\r\n") part = part.slice(0, -2);
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd !== -1) {
      const headers = part.slice(0, headerEnd).toString("utf8");
      // Anchored to a parameter boundary, so `filename="..."` is never read as the field name.
      const name = /;\s*name="([^"]+)"/i.exec(headers)?.[1];
      if (name) {
        parts.push({
          name,
          filename: /;\s*filename="([^"]*)"/i.exec(headers)?.[1],
          type: /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim() || "",
          value: part.slice(headerEnd + 4),
        });
      }
    }
    start = next;
  }
  return parts;
}

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false;
  return signature.every((value, index) => bytes[index] === value);
}

export function detectKind(bytes: Uint8Array): FileKind | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return "pdf";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpg";
  return null;
}

function mimeAgrees(mime: string, kind: FileKind): boolean {
  const normalized = mime.toLowerCase().split(";")[0].trim();
  if (!normalized || normalized === "application/octet-stream") return true;
  return normalized === MIME_BY_KIND[kind];
}

export function pngIsReadable(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  let offset = 8;
  let sawIhdr = false;
  let sawIend = false;
  while (offset + 8 <= bytes.length) {
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const next = offset + 12 + length;
    if (length > bytes.length || next > bytes.length) return false;
    if (type === "IHDR") sawIhdr = true;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
    offset = next;
  }
  return sawIhdr && sawIend;
}

export function jpegIsReadable(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  for (let index = 2; index < bytes.length - 1; index += 1) {
    if (bytes[index] === 0xff && bytes[index + 1] === 0xd9) return true;
  }
  return false;
}

async function readBoundedBody(request: Request): Promise<Uint8Array | "TOO_LARGE"> {
  const declared = request.headers.get("content-length");
  if (declared && Number(declared) > MAX_REQUEST_BYTES) return "TOO_LARGE";
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_REQUEST_BYTES) {
      await reader.cancel();
      return "TOO_LARGE";
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** Checks consent, type, magic bytes and size. PDFs are parsed and stripped in the worker. Nothing is stored. */
export async function prepareUpload(request: Request): Promise<PrepareResult> {
  const body = await readBoundedBody(request);
  if (body === "TOO_LARGE") return failure("FILE_TOO_LARGE");
  const parts = parseMultipart(body, request.headers.get("content-type") || "");
  const consent = parts.find((part) => part.name === "consent" && !part.filename);
  if (!consent || consent.value.toString("utf8") !== "true") return failure("CONSENT_REQUIRED");
  const uploaded = parts.find((part) => part.name === "file" && part.filename !== undefined);
  if (!uploaded) return failure("UNREADABLE_FILE");
  if (uploaded.value.length > MAX_FILE_BYTES) return failure("FILE_TOO_LARGE");
  const kind = detectKind(uploaded.value);
  if (!kind || !mimeAgrees(uploaded.type, kind)) return failure("INVALID_FILE_TYPE");
  if (kind === "png") {
    if (!pngIsReadable(uploaded.value)) return failure("UNREADABLE_FILE");
    return { ok: true, file: { bytes: Buffer.from(uploaded.value), mediaType: "image/png" } };
  }
  if (kind === "jpg") {
    if (!jpegIsReadable(uploaded.value)) return failure("UNREADABLE_FILE");
    return { ok: true, file: { bytes: Buffer.from(uploaded.value), mediaType: "image/jpeg" } };
  }
  try {
    const cleaned = await sanitizePdfInWorker(uploaded.value);
    return { ok: true, file: { bytes: cleaned, mediaType: "application/pdf" } };
  } catch {
    return failure("UNREADABLE_FILE");
  }
}
