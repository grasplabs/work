import { generateHTML, generateJSON, resolveExtensions } from "@tiptap/core";
import type { AnyExtension, JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";

import { AiHolder } from "./ai-plugin.ts";
import { CheckHolder } from "./check-plugin.ts";
import { editorExtensions, WordsHolder } from "./extensions.ts";
import { SlashHolder } from "./slash.ts";
import type { KindWords } from "./slash.ts";

// A document's Markdown read the way the document editor reads it
// (extensions.ts), with no editor drawn: as its tree of blocks and marks,
// which a Word file is written from (artifact-viewer/export-docx.ts), and
// as the HTML it draws, which a print and a rich copy take; and HTML (a
// Word file as Mammoth reads it) as the Markdown the editor would write
// of it. One grammar, so callouts, sections and checklists export as they
// are written.

/** No words: nothing is drawn that says any. */
const noKinds: KindWords = {
  askAi: "",
  paragraph: "",
  heading1: "",
  heading2: "",
  heading3: "",
  bulletList: "",
  orderedList: "",
  taskList: "",
  blockquote: "",
  codeBlock: "",
  callout: "",
  details: "",
  table: "",
  divider: "",
};

let resolved: AnyExtension[] | undefined;

/** The editor's extensions, flattened as an editor would, made once. */
const extensions = (): AnyExtension[] => {
  resolved ??= resolveExtensions(
    editorExtensions({
      words: new WordsHolder({
        placeholder: "",
        heading: "",
        summary: "",
        expand: "",
        collapse: "",
        checkbox: (words) => words,
        emptyLine: null,
      }),
      slash: new SlashHolder(noKinds),
      ai: new AiHolder(),
      check: new CheckHolder(),
    })
  );
  return resolved;
};

/** `markdown` as the document editor's tree: its blocks, their marks and attributes. */
export const documentJsonOf = (markdown: string): JSONContent =>
  new MarkdownManager({ extensions: extensions() }).parse(markdown);

/** `markdown` as the HTML the document editor draws of it. */
export const documentHtmlOf = (markdown: string): string =>
  generateHTML(documentJsonOf(markdown), extensions());

/** `html` as the Markdown the document editor writes of it: what it keeps of a Word file read as HTML. */
export const documentMarkdownOfHtml = (html: string): string =>
  new MarkdownManager({ extensions: extensions() })
    .serialize(generateJSON(html, extensions()))
    .trim();
