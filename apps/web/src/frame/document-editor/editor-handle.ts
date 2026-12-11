import type { DocumentAiApi } from "@grasp-os/shared/document-ai";
import type { Editor } from "@tiptap/react";

// What a page holds of the document editor it draws (document-editor.tsx)
// to act on it from its own bar: Check writing, Import, the title's Enter
// into the body. Made once by the page, as the editor's other holders are
// (extensions.ts, slash.ts); the editor puts itself in it while drawn.
//
//   const [handle] = useState(() => new DocumentEditorHandle());
//   <DocumentEditor handle={handle} … />
//   <Button onClick={() => handle.check()}>Check writing</Button>

/** Writing help for the document: `session.documentAi`, or a test's script. */
export type DocumentAi = DocumentAiApi;

/** What the drawn editor hands its handle: itself, and its check. */
interface Attached {
  editor: Editor;
  check: () => void;
}

export class DocumentEditorHandle {
  #attached: Attached | null = null;

  /** Puts the drawn editor in the handle; done by the editor itself. */
  attach(attached: Attached): void {
    this.#attached = attached;
  }

  /** Takes it out as the editor goes; done by the editor itself. */
  detach(editor: Editor): void {
    if (this.#attached?.editor === editor) {
      this.#attached = null;
    }
  }

  /** The editor drawn now, if any. */
  get editor(): Editor | null {
    return this.#attached?.editor ?? null;
  }

  /** Checks the writing, as Check writing (⇧⌘K) does. */
  check(): void {
    this.#attached?.check();
  }

  /** Puts the caret at the start of the body, as Enter in the title does. */
  focusStart(): void {
    this.#attached?.editor.chain().focus("start").run();
  }

  /**
   * Puts `content` in the document, as one step Undo takes back: in place
   * of all of it (`replace`), or at the caret. Markdown, or the HTML a Word
   * file was read as.
   */
  load(
    content: string,
    contentType: "markdown" | "html",
    mode: "replace" | "insert"
  ): boolean {
    const editor = this.#attached?.editor;
    if (editor === undefined || !editor.isEditable) {
      return false;
    }
    const chain = editor.chain().focus();
    return (
      mode === "replace"
        ? chain.setContent(content, { contentType, emitUpdate: true })
        : chain.insertContent(content, { contentType })
    ).run();
  }
}
