const zlib = require("zlib");
const { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } = require("pdf-lib");

/** Per-stream and total inflated ceilings. A decompression bomb trips these and never reaches the AI. */
const MAX_STREAM_OUTPUT = 8 * 1024 * 1024;
const MAX_TOTAL_OUTPUT = 16 * 1024 * 1024;
const MAX_STREAMS = 2000;

const DROP_KEYS = new Set(["JS", "JavaScript", "AA", "Launch", "EmbeddedFiles", "RichMedia", "XFA", "EF"]);

class UnreadablePdf extends Error {
  constructor() {
    super("UNREADABLE_FILE");
    this.code = "UNREADABLE_FILE";
  }
}

function nameOf(object) {
  if (!object) return "";
  if (typeof object.encodedName === "string") return object.encodedName;
  if (typeof object.asString === "function") return object.asString();
  return String(object);
}

function resolve(object, context, depth) {
  let current = object;
  let guard = depth || 0;
  while (current instanceof PDFRef && guard < 8) {
    current = context.lookup(current);
    guard += 1;
  }
  return current;
}

function isDangerousAction(object, context) {
  const dict = resolve(object, context, 0);
  if (!(dict instanceof PDFDict)) return false;
  const subtype = resolve(dict.get(PDFName.of("S")), context, 0);
  const subtypeName = nameOf(subtype);
  if (subtypeName === "/JavaScript" || subtypeName === "/Launch") return true;
  if (dict.has(PDFName.of("JS")) || dict.has(PDFName.of("JavaScript"))) return true;
  if (dict.has(PDFName.of("EF")) || dict.has(PDFName.of("EmbeddedFiles"))) return true;
  return false;
}

function stripDict(dict, context, seen) {
  if (!(dict instanceof PDFDict) || seen.has(dict)) return;
  seen.add(dict);
  for (const [key, value] of dict.entries()) {
    const bare = nameOf(key).replace(/^\//, "");
    if (DROP_KEYS.has(bare)) {
      dict.delete(key);
      continue;
    }
    if ((bare === "OpenAction" || bare === "A" || bare === "Next") && isDangerousAction(value, context)) {
      dict.delete(key);
      continue;
    }
    const resolved = resolve(value, context, 0);
    if (resolved instanceof PDFDict) stripDict(resolved, context, seen);
    else if (resolved instanceof PDFArray) stripArray(resolved, context, seen);
    else if (resolved instanceof PDFRawStream) stripDict(resolved.dict, context, seen);
  }
}

function stripArray(array, context, seen) {
  if (seen.has(array)) return;
  seen.add(array);
  for (let index = 0; index < array.size(); index += 1) {
    const resolved = resolve(array.get(index), context, 0);
    if (resolved instanceof PDFDict) {
      if (isDangerousAction(resolved, context)) {
        for (const [key] of resolved.entries()) resolved.delete(key);
      } else {
        stripDict(resolved, context, seen);
      }
    } else if (resolved instanceof PDFArray) stripArray(resolved, context, seen);
  }
}

function preflightStreams(buffer) {
  const streamToken = Buffer.from("stream");
  let cursor = 0;
  let streams = 0;
  let total = 0;

  while (cursor < buffer.length) {
    const found = buffer.indexOf(streamToken, cursor);
    if (found === -1) return;
    if (found >= 3 && buffer.slice(found - 3, found).toString("latin1") === "end") {
      cursor = found + streamToken.length;
      continue;
    }

    let dataStart = found + streamToken.length;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buffer[dataStart] === 0x0a || buffer[dataStart] === 0x0d) dataStart += 1;
    else {
      cursor = found + streamToken.length;
      continue;
    }

    const dictStart = buffer.lastIndexOf("<<", found);
    const dict = dictStart === -1 ? "" : buffer.slice(dictStart, found).toString("latin1");
    const lengthMatch = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict);
    let length;
    if (lengthMatch) {
      length = Number(lengthMatch[1]);
      if (!Number.isFinite(length) || length < 0 || dataStart + length > buffer.length) throw new UnreadablePdf();
    } else {
      const end = buffer.indexOf("endstream", dataStart);
      if (end === -1 || end - dataStart > MAX_STREAM_OUTPUT) throw new UnreadablePdf();
      length = end - dataStart;
      if (length > 0 && buffer[dataStart + length - 1] === 0x0a) length -= 1;
      if (length > 0 && buffer[dataStart + length - 1] === 0x0d) length -= 1;
    }

    streams += 1;
    if (streams > MAX_STREAMS) throw new UnreadablePdf();

    const raw = buffer.slice(dataStart, dataStart + length);
    const output = inflateIfNeeded(raw, /\/FlateDecode/.test(dict));
    total += output;
    if (total > MAX_TOTAL_OUTPUT) throw new UnreadablePdf();
    cursor = dataStart + length;
  }
}

function inflateIfNeeded(raw, flate) {
  if (!flate) {
    if (raw.length > MAX_STREAM_OUTPUT) throw new UnreadablePdf();
    return raw.length;
  }
  try {
    return inflate(raw, zlib.inflateSync);
  } catch (error) {
    if (error instanceof UnreadablePdf) throw error;
    try {
      return inflate(raw, zlib.inflateRawSync);
    } catch (rawError) {
      if (rawError instanceof UnreadablePdf) throw rawError;
      throw new UnreadablePdf();
    }
  }
}

function inflate(raw, inflateSync) {
  try {
    const output = inflateSync(raw, { maxOutputLength: MAX_STREAM_OUTPUT });
    return output.length;
  } catch (error) {
    if (error && (error.code === "ERR_BUFFER_TOO_LARGE" || error.code === "Z_BUF_ERROR")) throw new UnreadablePdf();
    throw error;
  }
}

async function sanitizePdf(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < 5 || buffer.slice(0, 5).toString("latin1") !== "%PDF-") throw new UnreadablePdf();
  preflightStreams(buffer);

  let document;
  try {
    document = await PDFDocument.load(buffer, {
      ignoreEncryption: false,
      updateMetadata: false,
      capNumbers: true,
      throwOnInvalidObject: true,
    });
  } catch (error) {
    if (error instanceof UnreadablePdf) throw error;
    throw new UnreadablePdf();
  }

  const seen = new Set();
  stripDict(document.catalog, document.context, seen);
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict) stripDict(object, document.context, seen);
    else if (object instanceof PDFRawStream) stripDict(object.dict, document.context, seen);
  }

  try {
    if (document.getPageCount() < 1) throw new UnreadablePdf();
    return Buffer.from(await document.save({ useObjectStreams: false, addDefaultPage: false }));
  } catch (error) {
    if (error instanceof UnreadablePdf) throw error;
    throw new UnreadablePdf();
  }
}

module.exports = {
  sanitizePdf,
  preflightStreams,
  UnreadablePdf,
  MAX_STREAM_OUTPUT,
  MAX_TOTAL_OUTPUT,
};
