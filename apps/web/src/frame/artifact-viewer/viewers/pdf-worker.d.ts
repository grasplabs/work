/**
 * pdf.js's worker as a module (`pdf.worker.min.mjs`), which the PDF
 * viewer runs in the page (pdf-viewer.tsx): what it exports, as pdf.js
 * reads it from `globalThis.pdfjsWorker`.
 */
declare module "pdfjs-dist/build/pdf.worker.min.mjs" {
  export const WorkerMessageHandler: unknown;
}
