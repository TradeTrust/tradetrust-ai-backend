import { existsSync } from "fs";
import path from "path";
import { Worker } from "worker_threads";
import { PDF_WORKER_RESOURCE_LIMITS, PDF_WORKER_TIMEOUT_MS } from "./limits";

export function pdfWorkerFile(): string {
  const candidates = [
    path.join(__dirname, "pdfSanitizeWorker.js"),
    path.join(process.cwd(), "src/upload/pdfSanitizeWorker.js"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("PDF sanitizer worker is missing");
  return found;
}

export function sanitizePdfInWorker(bytes: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(pdfWorkerFile(), {
      workerData: Buffer.from(bytes),
      resourceLimits: PDF_WORKER_RESOURCE_LIMITS,
    });
    let settled = false;
    const finish = (error: Error | null, pdf?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      if (error) reject(error);
      else resolve(pdf as Buffer);
    };
    const timer = setTimeout(() => finish(new Error("UNREADABLE_FILE")), PDF_WORKER_TIMEOUT_MS);
    worker.once("message", (message: { ok?: boolean; pdf?: Uint8Array }) => {
      if (message?.ok && message.pdf) finish(null, Buffer.from(message.pdf));
      else finish(new Error("UNREADABLE_FILE"));
    });
    worker.once("error", () => finish(new Error("UNREADABLE_FILE")));
    worker.once("exit", (code) => {
      if (!settled && code !== 0) finish(new Error("UNREADABLE_FILE"));
    });
  });
}
