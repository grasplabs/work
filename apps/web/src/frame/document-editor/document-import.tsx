import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { toast } from "@grasp-os/ui/components/toast";
import { UploadIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef } from "react";
import type { ReactElement } from "react";

import type { DocumentEditorHandle } from "./editor-handle.ts";

// Import .docx / .md… in a document's "…": a Word file, Markdown or plain
// text put into the document as one step Undo takes back: in place of an
// empty document, else at the caret. A Word file is read in the page by
// Mammoth (loaded only when one is chosen) as the HTML of its headings,
// lists, tables, links and emphasis, which the editor reads as its own.

const styles = stylex.create({ picker: { display: "none" } });

/** What the file picker takes. */
const accepted = ".docx,.md,.markdown,.txt";

/** A file read for the document: its content and its kind, or nothing when it couldn't be read. */
type Read = { content: string; type: "markdown" | "html" } | undefined;

/** Reads `file` as the editor takes it. Outside the hook: the React Compiler doesn't compile `try`. */
const readFile = async (file: File): Promise<Read> => {
  try {
    if (/\.docx$/iu.test(file.name)) {
      const { default: mammoth } = await import("mammoth/mammoth.browser.js");
      const { value } = await mammoth.convertToHtml({
        arrayBuffer: await file.arrayBuffer(),
      });
      return { content: value, type: "html" };
    }
    return { content: await file.text(), type: "markdown" };
  } catch {
    return undefined;
  }
};

/**
 * Import into the document `handle` holds: its item for the "…", and the
 * hidden file picker it opens, to draw on the page.
 */
export const useDocumentImport = (
  handle: DocumentEditorHandle
): { item: DropdownMenuMoreItem; picker: ReactElement } => {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  const take = async (file: File) => {
    const { name } = file;
    const read = await readFile(file);
    const empty = handle.editor?.isEmpty ?? true;
    if (
      read === undefined ||
      !handle.load(read.content, read.type, empty ? "replace" : "insert")
    ) {
      toast.error(
        t`Grasp couldn't read ${name}. Try a .docx, .md or .txt file.`
      );
      return;
    }
    toast.success(t`Imported ${name}`);
  };
  return {
    item: {
      label: t`Import .docx / .md…`,
      icon: UploadIcon,
      onSelect: () => {
        input.current?.click();
      },
    },
    picker: (
      <input
        accept={accepted}
        aria-hidden="true"
        onChange={(event) => {
          const [file] = event.target.files ?? [];
          event.target.value = "";
          if (file !== undefined) {
            void take(file);
          }
        }}
        ref={input}
        tabIndex={-1}
        type="file"
        {...stylex.props(styles.picker)}
      />
    ),
  };
};
