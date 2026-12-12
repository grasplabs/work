import * as stylex from "@stylexjs/stylex";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Extension } from "@tiptap/react";

import { editorStyles } from "./styles.ts";

// The passage Grasp writes for (ai-writer.ts and its bars): where it
// stands in the document, kept in step with every change, and painted
// while the person asks (the words they chose stay marked as focus moves
// to the prompt), while Grasp writes (a soft shimmer) and while its
// suggestion waits (the old words a step back). Its keys: ⌘J (Ctrl+J)
// anywhere, and Space at the start of an empty line.

/** Where Grasp writes, and how far it got. */
export interface AiTarget {
  from: number;
  to: number;
  phase: "asking" | "writing" | "suggested";
}

export const aiKey = new PluginKey<AiTarget | null>("document-editor-ai");

/** What the React side hands the keys: whether there is writing help, and how to open it. */
export class AiHolder {
  /** Opens the prompt at the selection, or at the caret on an empty line. */
  open: (() => void) | null = null;
  /** The prompt's opener now: none where the document has no writing help. */
  setOpen(open: (() => void) | null): void {
    this.open = open;
  }
}

/** Each phase's paint on the passage. */
const paints: Readonly<Record<AiTarget["phase"], stylex.StyleXStyles>> = {
  asking: editorStyles.aiAsking,
  writing: editorStyles.aiWriting,
  suggested: editorStyles.aiSuggested,
};

const phases = new Set<unknown>(["asking", "writing", "suggested"]);

/** Whether a transaction's meta is a target. */
const isTarget = (value: unknown): value is AiTarget =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "from") === "number" &&
  typeof Reflect.get(value, "to") === "number" &&
  phases.has(Reflect.get(value, "phase"));

/** The target after `tr`: as a meta set it, else its old place mapped through the change. */
const next = (tr: Transaction, last: AiTarget | null): AiTarget | null => {
  const meta: unknown = tr.getMeta(aiKey);
  if (meta === null) {
    return null;
  }
  if (isTarget(meta)) {
    return meta;
  }
  if (last === null || !tr.docChanged) {
    return last;
  }
  const from = tr.mapping.mapResult(last.from, 1).pos;
  const to = Math.max(from, tr.mapping.mapResult(last.to, -1).pos);
  return { ...last, from, to };
};

/** Whether the caret stands alone in an empty paragraph: where Space asks Grasp to write. */
export const onEmptyLine = (state: EditorState): boolean => {
  const { selection } = state;
  const { $from } = selection;
  return (
    selection.empty &&
    $from.parent.type.name === "paragraph" &&
    $from.parent.content.size === 0
  );
};

/** Sets the target (null clears it) without a step in the history. */
export const setTarget = (
  state: EditorState,
  target: AiTarget | null
): Transaction =>
  state.tr.setMeta(aiKey, target).setMeta("addToHistory", false);

/** The keys and the paint of writing with Grasp. */
export const AiKeys = Extension.create<{ holder: AiHolder | null }>({
  name: "aiKeys",
  addOptions() {
    return { holder: null };
  },
  addKeyboardShortcuts() {
    const { holder } = this.options;
    return {
      "Mod-j": () => {
        if (holder?.open === null || holder?.open === undefined) {
          return false;
        }
        holder.open();
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    const { holder } = this.options;
    return [
      new Plugin<AiTarget | null>({
        key: aiKey,
        state: {
          init: () => null,
          apply: (tr, last) => next(tr, last),
        },
        props: {
          decorations: (state) => {
            const target = aiKey.getState(state);
            if (target === null || target === undefined) {
              return null;
            }
            if (target.from >= target.to) {
              return null;
            }
            return DecorationSet.create(state.doc, [
              Decoration.inline(target.from, target.to, {
                class: stylex.props(paints[target.phase]).className ?? "",
              }),
            ]);
          },
          handleKeyDown: (view, event) => {
            if (
              event.key !== " " ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              holder?.open === null ||
              holder?.open === undefined ||
              !onEmptyLine(view.state)
            ) {
              return false;
            }
            event.preventDefault();
            holder.open();
            return true;
          },
        },
      }),
    ];
  },
});
