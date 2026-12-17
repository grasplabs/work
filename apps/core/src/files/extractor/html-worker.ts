import { htmlMarkdown } from "./html.ts";
import { extractor } from "./worker.ts";

export default extractor({ "text/html": htmlMarkdown });
