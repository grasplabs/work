import { getDocumentProxy } from "unpdf";
import type { PDFDocumentProxy } from "unpdf/pdfjs";

import { Markdown } from "./markdown.ts";

/** Match unpdf's text and line breaks, trimming only the page's outer edges. */
const appendPage = async (
  markdown: Markdown,
  pdf: PDFDocumentProxy,
  pageNumber: number
): Promise<void> => {
  const page = await pdf.getPage(pageNumber);
  try {
    const { items } = await page.getTextContent();
    const last = items.findLastIndex(
      (item) => "str" in item && item.str.trim() !== ""
    );
    let started = false;
    for (const [index, item] of items.entries()) {
      if (index > last) {
        break;
      }
      if (!("str" in item)) {
        continue;
      }
      const text = started ? item.str : item.str.trimStart();
      if (!started && text === "") {
        continue;
      }
      started = true;
      markdown.append(index === last ? text.trimEnd() : text);
      if (item.hasEOL && index !== last) {
        markdown.append("\n");
      }
    }
  } finally {
    page.cleanup();
  }
};

/** A PDF, a section per page, including pages without a text layer. */
export const pdfMarkdown = async (bytes: Uint8Array): Promise<string> => {
  // A copy: pdf.js may take over the buffer it's given.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const markdown = new Markdown();
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      markdown.append(
        `${pageNumber === 1 ? "" : "\n\n"}## Page ${pageNumber}\n\n`
      );
      // oxlint-disable-next-line no-await-in-loop -- release each page before reading the next
      await appendPage(markdown, pdf, pageNumber);
    }
    return markdown.toString();
  } finally {
    await pdf.loadingTask.destroy();
  }
};
