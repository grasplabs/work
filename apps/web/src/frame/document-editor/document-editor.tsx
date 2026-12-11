import { Button } from "@grasp-os/ui/components/button";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Icon, UndoIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor, JSONContent } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";

import { CheckBar, SuggestionPopover, useChecker } from "./ai-checker.tsx";
import { AiCommandBar } from "./ai-command.tsx";
import { DiffCard, WritingPill } from "./ai-diff.tsx";
import { AiHolder } from "./ai-plugin.ts";
import { useAiWriter } from "./ai-writer.ts";
import { BlockHandle } from "./block-handle.tsx";
import { BubbleBar } from "./bubble-bar.tsx";
import { CheckHolder } from "./check-plugin.ts";
import type { DocumentAi, DocumentEditorHandle } from "./editor-handle.ts";
import { editorExtensions, WordsHolder } from "./extensions.ts";
import type { EditorWords } from "./extensions.ts";
import { FloatingOutline } from "./floating-outline.tsx";
import { markdownOf } from "./markdown.ts";
import { SlashMenu, useKindWords } from "./slash-menu.tsx";
import { SlashHolder } from "./slash.ts";
import { editorStyles } from "./styles.ts";
import { Toolbar } from "./toolbar.tsx";

// The document editor: one flowing document written in place and kept as
// Markdown, on Tiptap (extensions.ts), after Damsko's DocumentEditor
// (grasplabs/ui). Pure paper by default: headings, lists and checklists,
// quotes, code, tables, callouts and collapsible sections, with Markdown
// shortcuts as you type (`# `, `- `, `1. `, `[ ] `, `> `, `>>> `),
// Markdown pasted in, `/` for the kinds of block (slash-menu.tsx), a
// bubble over a selection (bubble-bar.tsx), a handle in the gutter to add
// or move a block (block-handle.tsx) and the outline's ticks on the right
// edge (floating-outline.tsx); the format bar (toolbar.tsx) only when the
// page asks for it (`showToolbar`). With writing help (`ai`), Grasp writes
// and rewrites in place (⌘J, Space on an empty line, `/ai`, Ask AI: the
// prompt, ai-command.tsx; its diff, ai-diff.tsx) and checks the writing
// (⇧⌘K: ai-checker.tsx). Read only, it is the same page without the bars.
// While Grasp rewrites all of it (`rewriting`) it is locked and says so,
// the new text shown as `value` streams in; once done the rewrite is one
// undo step, and Undo rewrite brings the old text back until the next
// edit. A page acts on it from its own bar through a `handle`
// (editor-handle.ts).
//
//   <DocumentEditor ariaLabel={t`Instructions`} value={body} onValueChange={setBody} />

export interface DocumentEditorProps {
  /** The document, as Markdown. */
  value: string;
  /** Runs with the whole document as Markdown after each change. */
  onValueChange?: (markdown: string) => void;
  /**
   * Whether it may be written: the format bar, the bubble and `/` only then.
   * @default true
   */
  editable?: boolean;
  /**
   * Grasp is rewriting it: locked, saying so, the `value` passed shown as it streams in.
   * @default false
   */
  rewriting?: boolean;
  /** What the empty document says until the first word. */
  placeholder?: string;
  /** Its name, said to a screen reader ("Instructions"). */
  ariaLabel: string;
  /**
   * The format bar over the document, as the page's `Aa` asks for it.
   * @default false
   */
  showToolbar?: boolean;
  /** Writing help: Grasp writes, rewrites and checks in place. None, none of it. */
  ai?: DocumentAi | undefined;
  /** The document's title, as the writing help is told it; its `ariaLabel` when left out. */
  documentTitle?: string;
  /** How the page acts on the editor from its own bar (editor-handle.ts). */
  handle?: DocumentEditorHandle | undefined;
}

/** Replaces the document without a step in its history and without telling the host. */
const replaceQuietly = (
  editor: Editor,
  content: string | JSONContent,
  markdown: boolean
) => {
  editor
    .chain()
    .setMeta("addToHistory", false)
    .setContent(content, {
      emitUpdate: false,
      ...(markdown ? { contentType: "markdown" as const } : {}),
    })
    .run();
};

/**
 * The document's own attributes: a named multi-line text box, read only
 * when it can't be written, busy while Grasp rewrites it.
 */
const attributesOf = ({
  ariaLabel,
  writable,
  rewriting,
}: {
  ariaLabel: string;
  writable: boolean;
  rewriting: boolean;
}): Record<string, string> => ({
  role: "textbox",
  "aria-multiline": "true",
  "aria-label": ariaLabel,
  ...(writable ? {} : { "aria-readonly": "true" }),
  ...(rewriting ? { "aria-busy": "true" } : {}),
  "data-slot": "document-editor-document",
  class:
    stylex.props(
      editorStyles.document,
      writable && editorStyles.editable,
      rewriting && editorStyles.rewriting
    ).className ?? "",
});

/** An effect's cleanup when it started nothing. */
const holdNothing = () => {
  // Nothing was started.
};

/** The rewrite's start and end, as the host turns `rewriting` on and off. */
const useRewrite = (editor: Editor | null, rewriting: boolean) => {
  const before = useRef<JSONContent | null>(null);
  const [undoable, setUndoable] = useState(false);
  useEffect(() => {
    if (editor === null) {
      return;
    }
    if (rewriting) {
      before.current = editor.getJSON();
      return;
    }
    const was = before.current;
    if (was !== null) {
      before.current = null;
      // One step in the history: the old document back quietly, then the
      // new one over it, so a single undo returns the old.
      const after = editor.getJSON();
      replaceQuietly(editor, was, false);
      editor.chain().setContent(after).run();
      setUndoable(true);
    }
  }, [editor, rewriting]);
  // The next edit makes the rewrite part of the document: Undo leaves.
  useEffect(() => {
    if (editor === null || !undoable) {
      return holdNothing;
    }
    const leave = () => {
      setUndoable(false);
    };
    editor.on("update", leave);
    return () => {
      editor.off("update", leave);
    };
  }, [editor, undoable]);
  const undo = () => {
    editor?.chain().focus().undo().run();
    setUndoable(false);
  };
  return { undoable, undo };
};

/** What Grasp is doing to the document, and the rewrite's undo. */
const Status = ({
  rewriting,
  undoable,
  onUndo,
}: {
  rewriting: boolean;
  undoable: boolean;
  onUndo: () => void;
}) => {
  const { t } = useLingui();
  if (rewriting) {
    return (
      <div aria-live="polite" {...stylex.props(editorStyles.status)}>
        <Shimmer>{t`Grasp is rewriting`}</Shimmer>
      </div>
    );
  }
  if (!undoable) {
    return null;
  }
  return (
    <div aria-live="polite" {...stylex.props(editorStyles.status)}>
      <span>{t`Rewritten by Grasp`}</span>
      <Button onClick={onUndo} size="xs" variant="ghost">
        <Icon icon={UndoIcon} />
        {t`Undo rewrite`}
      </Button>
    </div>
  );
};

/**
 * Grasp's writing help over the document: the prompt, the pill while it
 * writes, its suggestion as a diff; a check's suggestion chosen, and the
 * check's bar.
 */
const WritingHelp = ({
  editor,
  writer,
  checker,
}: {
  editor: Editor;
  writer: ReturnType<typeof useAiWriter>;
  checker: ReturnType<typeof useChecker>;
}) => {
  const { writing } = writer;
  const { chosen } = checker;
  const grammar = checker.shown.filter(
    ({ mark }) => mark.category === "spelling_grammar"
  ).length;
  return (
    <>
      {writing.phase === "asking" ? (
        <AiCommandBar
          drafting={writing.drafting}
          editor={editor}
          onClose={writer.handleDiscard}
          onRun={writer.handleRun}
        />
      ) : null}
      {writing.phase === "writing" ? (
        <WritingPill editor={editor} onCancel={writer.handleDiscard} />
      ) : null}
      {writing.phase === "suggested" ? (
        <DiffCard
          editor={editor}
          markdown={writing.markdown}
          onAccept={writer.handleAccept}
          onDiscard={writer.handleDiscard}
          onInsertBelow={writer.handleInsertBelow}
          onRefine={writer.handleRefine}
          onRetry={writer.handleRetry}
          // Continuing keeps the passage: what comes shows as added alone.
          original={writing.continuing ? "" : writing.original}
        />
      ) : null}
      {chosen === undefined ? null : (
        <SuggestionPopover
          editor={editor}
          key={chosen.mark.id}
          mark={chosen.mark}
          onApply={() => {
            checker.handleApply(chosen.mark.id);
          }}
          onClose={checker.handleClose}
          onIgnore={() => {
            checker.handleIgnore(chosen.mark.id);
          }}
          suggestion={chosen.suggestion}
        />
      )}
      <CheckBar
        checking={checker.checking}
        count={checker.shown.length}
        grammar={grammar}
        onDone={checker.handleDone}
        onFixGrammar={checker.handleFixGrammar}
        onStep={checker.handleStep}
      />
    </>
  );
};

/** The document editor (see the file's head). */
export const DocumentEditor = ({
  value,
  onValueChange,
  editable = true,
  rewriting = false,
  placeholder,
  ariaLabel,
  showToolbar = false,
  ai,
  documentTitle,
  handle,
}: DocumentEditorProps) => {
  const { t } = useLingui();
  const kindWords = useKindWords();
  const frame = useRef<HTMLDivElement>(null);
  const words: EditorWords = {
    placeholder:
      placeholder ??
      (ai === undefined
        ? t`Write here, or type / for headings, lists and more.`
        : t`Press Space for AI, or '/' for commands…`),
    heading: t`Heading`,
    summary: t`Section title`,
    expand: t`Show section`,
    collapse: t`Hide section`,
    checkbox: (item) => t`Done: ${item}`,
    emptyLine:
      ai === undefined ? null : t`Press Space for AI, or '/' for commands…`,
  };
  // The extensions read their words through these, so a change of
  // language needs no new editor.
  // oxlint-disable-next-line react/hook-use-state -- made once, never replaced
  const [said] = useState(() => new WordsHolder(words));
  // oxlint-disable-next-line react/hook-use-state -- made once, never replaced
  const [slash] = useState(() => new SlashHolder(kindWords));
  useEffect(() => {
    said.set(words);
  });
  // oxlint-disable-next-line react/hook-use-state -- made once, never replaced
  const [aiHolder] = useState(() => new AiHolder());
  // oxlint-disable-next-line react/hook-use-state -- made once, never replaced
  const [checkHolder] = useState(() => new CheckHolder());
  // oxlint-disable-next-line react/hook-use-state -- made once, never replaced
  const [extensions] = useState(() =>
    editorExtensions({ words: said, slash, ai: aiHolder, check: checkHolder })
  );
  const writable = editable && !rewriting;
  const editor = useEditor({
    extensions,
    content: value,
    contentType: "markdown",
    editable: writable,
    editorProps: {
      attributes: attributesOf({ ariaLabel, writable, rewriting }),
    },
  });
  useEffect(() => {
    editor?.setEditable(writable, false);
    editor?.setOptions({
      editorProps: {
        attributes: attributesOf({ ariaLabel, writable, rewriting }),
      },
    });
  }, [editor, writable, rewriting, ariaLabel]);
  // Each change, as Markdown, to the host.
  useEffect(() => {
    if (editor === null || onValueChange === undefined) {
      return holdNothing;
    }
    const tell = ({ editor: changed }: { editor: Editor }) => {
      onValueChange(markdownOf(changed));
    };
    editor.on("update", tell);
    return () => {
      editor.off("update", tell);
    };
  }, [editor, onValueChange]);
  // The rewrite first: it keeps the old document before the streamed words replace it.
  const { undoable, undo } = useRewrite(editor, rewriting);
  // A document changed outside (a reset, the rewrite's stream) is shown.
  useEffect(() => {
    if (editor !== null && markdownOf(editor) !== value.trimEnd()) {
      replaceQuietly(editor, value, true);
    }
  }, [editor, value]);
  const helped = writable ? ai : undefined;
  const title = documentTitle ?? ariaLabel;
  const writer = useAiWriter({
    editor,
    ai: helped,
    title,
    holder: aiHolder,
  });
  const checker = useChecker({ editor, ai, title, holder: checkHolder });
  // `/ai` opens the prompt where there is writing help.
  useEffect(() => {
    slash.setAskAi(helped === undefined ? null : writer.handleOpen);
  });
  // The page acts on the editor through its handle while it is drawn.
  useEffect(() => {
    if (editor !== null && handle !== undefined) {
      handle.attach({ editor, check: checker.handleRun });
    }
  });
  useEffect(() => {
    if (editor === null || handle === undefined) {
      return holdNothing;
    }
    return () => {
      handle.detach(editor);
    };
  }, [editor, handle]);
  // ⇧⌘K checks the writing wherever the focus is on the page.
  useEffect(() => {
    if (ai === undefined || !writable) {
      return holdNothing;
    }
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        checker.handleRun();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  });
  return (
    <div
      data-rewriting={rewriting || undefined}
      data-slot="document-editor"
      ref={frame}
      {...stylex.props(editorStyles.frame)}
    >
      {editor !== null && writable && showToolbar ? (
        <Toolbar editor={editor} />
      ) : null}
      <Status onUndo={undo} rewriting={rewriting} undoable={undoable} />
      <EditorContent editor={editor} />
      {editor === null ? null : <FloatingOutline editor={editor} />}
      {editor !== null && writable ? (
        <>
          <BlockHandle editor={editor} frame={frame} />
          {writer.writing.phase === "idle" ? (
            <BubbleBar
              editor={editor}
              onAskAi={helped === undefined ? undefined : writer.handleOpen}
            />
          ) : null}
          <SlashMenu editor={editor} holder={slash} />
        </>
      ) : null}
      {editor === null ? null : (
        <WritingHelp checker={checker} editor={editor} writer={writer} />
      )}
    </div>
  );
};
