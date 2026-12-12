import {
  documentContextMaxLength,
  documentTitleMaxLength,
} from "@grasp-os/shared/document-ai";
import type {
  DocumentRewriteInput,
  DocumentRewritePreset,
} from "@grasp-os/shared/document-ai";
import { toast } from "@grasp-os/ui/components/toast";
import type { JSONContent } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";

import { changeFailureText } from "../../core-dropped-error.ts";
import { aiKey, onEmptyLine, setTarget } from "./ai-plugin.ts";
import type { AiHolder, AiTarget } from "./ai-plugin.ts";
import type { DocumentAi } from "./editor-handle.ts";
import { passageOf } from "./markdown.ts";

// Writing with Grasp in the document: the passage chosen (or the empty
// line the caret is on) is asked about in the prompt (ai-command.tsx),
// painted at once while Grasp writes (ai-plugin.ts), and what comes back
// is shown as a diff in its place (ai-diff.tsx) until the person accepts
// it, as one step Undo takes back, inserts it below, asks again, refines
// it, or discards it. Nothing changes in the document before Accept.

/** What the person asked of Grasp: a preset, words of their own, or both. */
export interface AiRequest {
  preset?: DocumentRewritePreset;
  instruction?: string;
  targetLanguage?: string;
}

/** Where writing with Grasp stands. */
export type Writing =
  | { phase: "idle" }
  | { phase: "asking"; drafting: boolean }
  | {
      phase: "writing";
      request: AiRequest;
      /** The passage as it was: empty for a draft. */
      original: string;
      /** What was sent to rewrite: the passage, or the suggestion a follow-up refines. */
      base: string;
      /** Whether what comes goes after the passage, which stays (Continue on a passage). */
      continuing: boolean;
    }
  | {
      phase: "suggested";
      request: AiRequest;
      original: string;
      base: string;
      continuing: boolean;
      markdown: string;
    };

/** A rewrite's answer, or why there is none in the person's words. */
type Answer = { ok: true; markdown: string } | { ok: false; message: string };

/** Asks for a rewrite, its failure as the person reads it. Outside the hook: the React Compiler doesn't compile `try`. */
const askFor = async (
  ai: DocumentAi,
  input: DocumentRewriteInput
): Promise<Answer> => {
  try {
    const { markdown } = await ai.rewrite(input);
    return { ok: true, markdown };
  } catch (error) {
    return { ok: false, message: changeFailureText(error) };
  }
};

/** The passage at `target` as Markdown: none where it has no words (a draft). */
const passageAt = (
  editor: Editor,
  target: { from: number; to: number }
): string =>
  editor.state.doc.textBetween(target.from, target.to, "\n\n").trim() === ""
    ? ""
    : passageOf(editor, target.from, target.to);

/** The target written for now, if any. */
const targetOf = (editor: Editor): AiTarget | null =>
  aiKey.getState(editor.state) ?? null;

/** `markdown` as what goes in the document: its blocks, or the words alone in a passage of one paragraph. */
const contentFor = (
  editor: Editor,
  target: { from: number; to: number },
  markdown: string
): JSONContent[] => {
  const blocks = editor.markdown?.parse(markdown).content ?? [
    { type: "paragraph", content: [{ type: "text", text: markdown }] },
  ];
  const { doc } = editor.state;
  const $from = doc.resolve(target.from);
  const $to = doc.resolve(target.to);
  const [only] = blocks;
  if (
    blocks.length === 1 &&
    only?.type === "paragraph" &&
    $from.parent.isTextblock &&
    $from.sameParent($to)
  ) {
    return only.content ?? [];
  }
  return blocks;
};

/**
 * Where the caret goes back to once writing with Grasp ends: the passage
 * chosen again, or inside the empty line the prompt took whole.
 */
const placeAfter = (
  editor: Editor,
  { from, to }: { from: number; to: number }
): number | { from: number; to: number } => {
  const { doc } = editor.state;
  const { size } = doc.content;
  if (from === to) {
    return Math.min(from, size);
  }
  const line = to <= size ? doc.nodeAt(from) : null;
  if (line?.isTextblock === true && line.content.size === 0) {
    return Math.min(from + 1, size);
  }
  return { from: Math.min(from, size), to: Math.min(to, size) };
};

/** Where the block holding `pos` ends, at the document's top level. */
const belowOf = (editor: Editor, pos: number): number => {
  const $pos = editor.state.doc.resolve(pos);
  return $pos.depth > 0 ? $pos.after(1) : pos;
};

/**
 * Writing with Grasp in `editor`, through `ai` (see the file's head): its
 * state, and what the prompt and the diff do. `holder` is how the keys
 * (⌘J, Space on an empty line, `/ai`) open the prompt.
 */
export const useAiWriter = ({
  editor,
  ai,
  title,
  holder,
}: {
  editor: Editor | null;
  ai: DocumentAi | undefined;
  title: string;
  holder: AiHolder;
}) => {
  const [writing, setWriting] = useState<Writing>({ phase: "idle" });
  // Each ask's number: an answer to one since replaced or cancelled is dropped.
  const asked = useRef(0);
  /** Back to writing by hand: nothing asked, the passage chosen again. */
  const clear = () => {
    asked.current += 1;
    setWriting({ phase: "idle" });
    if (editor === null) {
      return;
    }
    const target = targetOf(editor);
    editor.view.dispatch(setTarget(editor.state, null));
    if (target !== null) {
      editor.chain().focus().setTextSelection(placeAfter(editor, target)).run();
    }
  };
  const open = () => {
    if (editor === null || ai === undefined || !editor.isEditable) {
      return;
    }
    const { state } = editor;
    const { selection } = state;
    const drafting = selection.empty;
    // On an empty line the line itself is the place: what comes takes it.
    const target = onEmptyLine(state)
      ? { from: selection.$from.before(), to: selection.$from.after() }
      : { from: selection.from, to: selection.to };
    asked.current += 1;
    editor.view.dispatch(setTarget(state, { ...target, phase: "asking" }));
    setWriting({ phase: "asking", drafting });
  };
  const run = async (request: AiRequest, base?: string) => {
    if (editor === null || ai === undefined) {
      return;
    }
    const target = targetOf(editor);
    if (target === null) {
      return;
    }
    const { doc } = editor.state;
    const asking = writing.phase === "writing" || writing.phase === "suggested";
    const original = asking ? writing.original : passageAt(editor, target);
    // Continue keeps the passage and writes on after it, through every follow-up.
    const continuing = asking
      ? writing.continuing
      : request.preset === "continue" && original !== "";
    const selection = base ?? original;
    editor.view.dispatch(
      setTarget(editor.state, { ...target, phase: "writing" })
    );
    setWriting({
      phase: "writing",
      request,
      original,
      base: selection,
      continuing,
    });
    asked.current += 1;
    const ticket = asked.current;
    const answer = await askFor(ai, {
      documentTitle: title.slice(0, documentTitleMaxLength),
      beforeContext: doc
        .textBetween(0, target.from, "\n\n")
        .slice(-documentContextMaxLength),
      selection,
      afterContext: doc
        .textBetween(target.to, doc.content.size, "\n\n")
        .slice(0, documentContextMaxLength),
      ...request,
      // The Brain where Grasp writes something new; a preset that only
      // reshapes the passage answers sooner without it.
      includeBrainContext:
        selection === "" ||
        request.preset === "continue" ||
        request.instruction !== undefined,
    });
    if (ticket !== asked.current) {
      return;
    }
    if (!answer.ok) {
      toast.error(answer.message);
      clear();
      return;
    }
    const now = targetOf(editor);
    if (now === null) {
      return;
    }
    editor.view.dispatch(
      setTarget(editor.state, { ...now, phase: "suggested" })
    );
    setWriting({
      phase: "suggested",
      request,
      original,
      base: selection,
      continuing,
      markdown: answer.markdown,
    });
  };
  /** Puts the suggestion under the passage's block, the passage kept. */
  const insertBelow = () => {
    const target = editor === null ? null : targetOf(editor);
    if (editor === null || target === null || writing.phase !== "suggested") {
      return;
    }
    const blocks = editor.markdown?.parse(writing.markdown).content ?? [];
    asked.current += 1;
    setWriting({ phase: "idle" });
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.setMeta(aiKey, null);
        return true;
      })
      .insertContentAt(belowOf(editor, target.to), blocks)
      .run();
  };
  /** Puts the suggestion in place of the passage (after it, continuing), as one step Undo takes back. */
  const accept = () => {
    const target = editor === null ? null : targetOf(editor);
    if (editor === null || target === null || writing.phase !== "suggested") {
      return;
    }
    if (writing.continuing) {
      insertBelow();
      return;
    }
    const content = contentFor(editor, target, writing.markdown);
    asked.current += 1;
    setWriting({ phase: "idle" });
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.setMeta(aiKey, null);
        return true;
      })
      .insertContentAt({ from: target.from, to: target.to }, content)
      .run();
  };
  const retry = () => {
    if (writing.phase === "suggested") {
      void run(writing.request, writing.base);
    }
  };
  /** Asks again of the suggestion shown, with the person's follow-up. */
  const refine = (instruction: string) => {
    if (writing.phase === "suggested" && instruction.trim() !== "") {
      void run({ instruction: instruction.trim() }, writing.markdown);
    }
  };
  // The keys open the prompt only where there is writing help to ask.
  useEffect(() => {
    holder.setOpen(ai === undefined || editor === null ? null : open);
  });
  return {
    writing,
    handleOpen: open,
    handleRun: (request: AiRequest) => {
      void run(request);
    },
    handleAccept: accept,
    handleInsertBelow: insertBelow,
    handleRetry: retry,
    handleRefine: refine,
    handleDiscard: clear,
  };
};
