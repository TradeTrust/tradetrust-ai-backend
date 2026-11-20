import { createCanvas, loadImage } from "@napi-rs/canvas";
import jsQR from "jsqr";
import QRCode from "qrcode";

const MAX_CODES_PER_IMAGE = 4;

/** Reads every QR payload printed on the uploaded pages or image. */
export async function readQrPayloads(images: Buffer[]): Promise<string[]> {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const bytes of images) {
    const image = await loadImage(bytes);
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    for (let attempt = 0; attempt < MAX_CODES_PER_IMAGE; attempt += 1) {
      const pixels = context.getImageData(0, 0, image.width, image.height);
      const code = jsQR(new Uint8ClampedArray(pixels.data), image.width, image.height, {
        inversionAttempts: "attemptBoth",
      });
      if (!code?.data) break;
      if (!seen.has(code.data)) {
        seen.add(code.data);
        found.push(code.data);
      }
      const xs = [
        code.location.topLeftCorner.x,
        code.location.topRightCorner.x,
        code.location.bottomLeftCorner.x,
        code.location.bottomRightCorner.x,
      ];
      const ys = [
        code.location.topLeftCorner.y,
        code.location.topRightCorner.y,
        code.location.bottomLeftCorner.y,
        code.location.bottomRightCorner.y,
      ];
      const pad = 12;
      const x = Math.max(0, Math.floor(Math.min(...xs) - pad));
      const y = Math.max(0, Math.floor(Math.min(...ys) - pad));
      const width = Math.min(image.width - x, Math.ceil(Math.max(...xs) - x + pad));
      const height = Math.min(image.height - y, Math.ceil(Math.max(...ys) - y + pad));
      context.fillStyle = "#ffffff";
      context.fillRect(x, y, width, height);
    }
  }
  return found;
}

/** A real QR image for one scanned payload. The SVG carries no script and no remote address. */
export async function qrSvg(payload: string): Promise<string> {
  const svg = await QRCode.toString(payload, {
    type: "svg",
    margin: 0,
    errorCorrectionLevel: "M",
    color: { dark: "#000000", light: "#ffffff" },
  });
  return svg
    .replace(/<\?xml[\s\S]*?\?>/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<svg\b/, '<svg width="100%" height="100%"')
    .trim();
}

function matchingDivClose(html: string, from: number): number {
  const token = /<\/?div\b[^>]*>/gi;
  token.lastIndex = from;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = token.exec(html))) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return match.index + match[0].length;
  }
  return -1;
}

/** Replaces each drawn QR placeholder with a code generated from the scanned payload. */
export async function placeQrCodes(html: string, payloads: string[]): Promise<string> {
  if (payloads.length === 0) return html;
  const svgs = await Promise.all(payloads.map((payload) => qrSvg(payload)));
  const opener = /<div\b[^>]*\bclass="[^"]*\bqr\b[^"]*"[^>]*>/gi;
  let result = "";
  let cursor = 0;
  let used = 0;
  let match: RegExpExecArray | null;
  while (used < svgs.length && (match = opener.exec(html))) {
    const closeAt = matchingDivClose(html, match.index + match[0].length);
    if (closeAt < 0) break;
    const open = /\bstyle=/.test(match[0])
      ? match[0]
      : match[0].replace(/>$/, ' style="width:150px;height:150px;line-height:0;font-size:0">');
    result += html.slice(cursor, match.index) + open + svgs[used] + "</div>";
    cursor = closeAt;
    used += 1;
    opener.lastIndex = closeAt;
  }
  result += html.slice(cursor);
  if (used > 0) return result;
  return `${html}${svgs
    .map((svg) => `<div class="qr" style="width:150px;height:150px;line-height:0;font-size:0">${svg}</div>`)
    .join("")}`;
}
