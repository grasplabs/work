import type { JSONContent } from "@tiptap/core";
import type { Editor } from "@tiptap/react";

// The document editor's Markdown out (document-editor.tsx), and a passage
// of it, as the writing help is given it (ai-writer.ts).

/** Markdown with never more than one blank line between blocks outside fenced code, whose lines stay as written. */
const tidy = (markdown: string): string =>
  markdown
    .split(/(?<fence>^```[\s\S]*?^```$)/mu)
    .map((part, index) =>
      index % 2 === 1 ? part : part.replaceAll(/\n{3,}/gu, "\n\n")
    )
    .join("")
    .trimEnd();

/**
 * The document as Markdown: never more than one blank line between
 * blocks outside fenced code, whose lines stay as written, and without
 * the empty paragraph the editor keeps at its end.
 */
export const markdownOf = (editor: Editor): string =>
  tidy(editor.getMarkdown());

/** Whether `value` is a node as Tiptap's JSON writes one. */
const isJsonContent = (value: unknown): value is JSONContent =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string";

/** The document's words from `from` to `to` as Markdown: empty for none. */
export const passageOf = (editor: Editor, from: number, to: number): string => {
  if (from >= to) {
    return "";
  }
  const slice = editor.state.doc.slice(from, to);
  const manager = editor.markdown;
  if (manager === undefined) {
    return editor.state.doc.textBetween(from, to, "\n\n");
  }
  const content: unknown = slice.content.toJSON();
  return tidy(
    manager.serialize({
      type: "doc",
      content: Array.isArray(content) ? content.filter(isJsonContent) : [],
    })
  ).trim();
};
