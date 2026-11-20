import { extractText, getDocumentProxy, renderPageAsImage } from "unpdf";

const MAX_PAGES = 3;

// OpenRouter charges a file-balance fee for a PDF upload. A rendered page is an
// ordinary image, which the same key can read, and the model still sees the layout.
export async function pdfPageImages(bytes: Buffer, scale = 1.5): Promise<Buffer[]> {
  const document = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const count = Math.min(document.numPages, MAX_PAGES);
    const images: Buffer[] = [];
    for (let page = 1; page <= count; page += 1) {
      const png = await renderPageAsImage(document, page, {
        canvasImport: () => import("@napi-rs/canvas"),
        scale,
      });
      images.push(Buffer.from(png));
    }
    if (images.length === 0) throw new Error("pdf has no pages");
    return images;
  } finally {
    const cleanup = (document as { destroy?: () => Promise<void> }).destroy;
    if (typeof cleanup === "function") await cleanup.call(document);
  }
}

/** Text of the first pages. GLM 5.3 accepts text and rejects images. */
export async function pdfPageText(bytes: Buffer): Promise<string> {
  const document = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const extracted = await extractText(document, { mergePages: false });
    return extracted.text
      .slice(0, MAX_PAGES)
      .map((page, index) => {
        const body = page.trim();
        return body ? `Page ${index + 1}\n${body}` : "";
      })
      .filter(Boolean)
      .join("\n\n");
  } finally {
    const cleanup = (document as { destroy?: () => Promise<void> }).destroy;
    if (typeof cleanup === "function") await cleanup.call(document);
  }
}
