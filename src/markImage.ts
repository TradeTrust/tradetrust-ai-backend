import { createCanvas, loadImage } from "@napi-rs/canvas";

export type MarkBox = { page: number; x: number; y: number; w: number; h: number };

/** page,x,y,width,height. The last four numbers are percentages of that page. */
export function readMarkBox(value: string): MarkBox | null {
  const parts = value.split(",").map((part) => Number(part.trim()));
  if (parts.length !== 5 || parts.some((part) => !Number.isFinite(part))) return null;
  const [page, x, y, w, h] = parts;
  if (!Number.isInteger(page) || page < 1 || w <= 0 || h <= 0) return null;
  if (x < 0 || y < 0 || x > 100 || y > 100 || w > 100 || h > 100) return null;
  return { page, x, y, w, h };
}

/** Copies one rectangle from a page image. The model only names the rectangle. */
export async function cropDataUrl(page: Buffer, box: MarkBox): Promise<string> {
  const image = await loadImage(page);
  const padX = image.width * 0.01;
  const padY = image.height * 0.01;
  const sx = Math.max(0, Math.min(image.width - 1, Math.round((box.x / 100) * image.width - padX)));
  const sy = Math.max(0, Math.min(image.height - 1, Math.round((box.y / 100) * image.height - padY)));
  const sw = Math.max(1, Math.min(image.width - sx, Math.round((box.w / 100) * image.width + padX * 2)));
  const sh = Math.max(1, Math.min(image.height - sy, Math.round((box.h / 100) * image.height + padY * 2)));
  const canvas = createCanvas(sw, sh);
  canvas.getContext("2d").drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  return `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`;
}

function attribute(attrs: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
  return match?.[1] ?? match?.[2] ?? "";
}

/** Replaces each data-box image with the pixels from that part of the page. */
export async function embedMarkImages(
  template: string,
  pages: Buffer[],
): Promise<{ template: string; urls: Map<string, string> }> {
  const urls = new Map<string, string>();
  let result = "";
  let cursor = 0;
  for (const match of template.matchAll(/<img\b([^>]*)\/?>/gi)) {
    const index = match.index ?? 0;
    result += template.slice(cursor, index);
    const attrs = match[1];
    const box = readMarkBox(attribute(attrs, "data-box"));
    const name = attribute(attrs, "data-field");
    const page = box ? pages[box.page - 1] : undefined;
    let tag = match[0].replace(/\s*data-box\s*=\s*(?:"[^"]*"|'[^']*')/i, "");
    if (box && page && name) {
      const url = await cropDataUrl(page, box);
      urls.set(name, url);
      tag = /\bsrc\s*=/.test(tag)
        ? tag.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*')/i, `src="${url}"`)
        : tag.replace(/<img\b/i, `<img src="${url}"`);
    }
    result += tag;
    cursor = index + match[0].length;
  }
  return { template: result + template.slice(cursor), urls };
}

/** Puts each cropped image on the matching credentialSubject field. */
export function applyMarkValues(payload: Record<string, unknown>, urls: Map<string, string>): void {
  const subject = payload.credentialSubject;
  if (!subject || typeof subject !== "object" || Array.isArray(subject)) return;
  const record = subject as Record<string, unknown>;
  urls.forEach((url, name) => {
    const entry = record[name];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      (entry as { value?: string }).value = url;
    } else {
      record[name] = { key: name, value: url };
    }
  });
}
