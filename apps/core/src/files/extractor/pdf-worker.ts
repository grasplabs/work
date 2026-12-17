import { pdfMarkdown } from "./pdf.ts";
import { extractor } from "./worker.ts";

export default extractor({ "application/pdf": pdfMarkdown });
