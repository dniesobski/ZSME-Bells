import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

let workerConfigured = false;

export function ensurePdfWorkerConfigured() {
  if (!workerConfigured) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    workerConfigured = true;
  }
}

export async function getPdfPageCountFromBuffer(buffer: ArrayBuffer): Promise<number> {
  ensurePdfWorkerConfigured();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const pages = pdf.numPages || 1;
  try {
    await loadingTask.destroy();
  } catch {
    // ignore cleanup error
  }
  return pages;
}

export { pdfjsLib };
