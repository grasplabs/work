import type { DocumentCheckCategory } from "@grasp-os/shared/document-ai";
import * as stylex from "@stylexjs/stylex";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Extension } from "@tiptap/react";

import { editorStyles } from "./styles.ts";

// A check's suggestions on the document (ai-checker.tsx draws the rest):
// each a whisper-quiet underline under the words it is about, coloured by
// what it is about, kept in step with every change, and gone once its
// words are. A press on underlined words chooses its suggestion.

/** A suggestion's words in the document. */
export interface Marked {
  id: string;
  category: DocumentCheckCategory;
  from: number;
  to: number;
}

/** The suggestions shown, and the one chosen. */
export interface CheckMarks {
  marked: Marked[];
  chosen: string | null;
}

const none: CheckMarks = { marked: [], chosen: null };

export const checkKey = new PluginKey<CheckMarks>("document-editor-check");

/** What the React side hands the plugin: what a press on a suggestion does. */
export class CheckHolder {
  choose: ((id: string) => void) | null = null;
  /** What a press on underlined words does now. */
  setChoose(choose: ((id: string) => void) | null): void {
    this.choose = choose;
  }
}

/** Each kind of suggestion's underline. */
const underlines: Readonly<Record<DocumentCheckCategory, stylex.StyleXStyles>> =
  {
    spelling_grammar: editorStyles.checkGrammar,
    clarity_tone: editorStyles.checkClarity,
    consistency: editorStyles.checkClarity,
    brain_fact: editorStyles.checkBrain,
  };

const isMarks = (value: unknown): value is CheckMarks =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray(Reflect.get(value, "marked"));

/** `last` mapped through the change `tr` made so far, the emptied ones gone. */
export const mapMarks = (tr: Transaction, last: CheckMarks): CheckMarks => {
  if (!tr.docChanged || last.marked.length === 0) {
    return last;
  }
  const marked = last.marked.flatMap((one) => {
    const from = tr.mapping.mapResult(one.from, 1).pos;
    const to = tr.mapping.mapResult(one.to, -1).pos;
    return to > from ? [{ ...one, from, to }] : [];
  });
  const chosen = marked.some(({ id }) => id === last.chosen)
    ? last.chosen
    : null;
  return { marked, chosen };
};

/** The marks after `tr`: as a meta set them, else mapped through the change. */
const next = (tr: Transaction, last: CheckMarks): CheckMarks => {
  const meta: unknown = tr.getMeta(checkKey);
  return isMarks(meta) ? meta : mapMarks(tr, last);
};

/** Sets the marks without a step in the history. */
export const setMarks = (state: EditorState, marks: CheckMarks): Transaction =>
  state.tr.setMeta(checkKey, marks).setMeta("addToHistory", false);

/** The marks shown now. */
export const marksOf = (state: EditorState): CheckMarks =>
  checkKey.getState(state) ?? none;

/** The underlines of a check's suggestions. */
export const CheckMarksExtension = Extension.create<{
  holder: CheckHolder | null;
}>({
  name: "checkMarks",
  addOptions() {
    return { holder: null };
  },
  addProseMirrorPlugins() {
    const { holder } = this.options;
    return [
      new Plugin<CheckMarks>({
        key: checkKey,
        state: {
          init: () => none,
          apply: (tr, last) => next(tr, last),
        },
        props: {
          decorations: (state) => {
            const { marked, chosen } = marksOf(state);
            if (marked.length === 0) {
              return null;
            }
            return DecorationSet.create(
              state.doc,
              marked.map((one) =>
                Decoration.inline(one.from, one.to, {
                  class:
                    stylex.props(
                      editorStyles.checkMark,
                      underlines[one.category],
                      one.id === chosen && editorStyles.checkChosen
                    ).className ?? "",
                  "data-suggestion": one.id,
                })
              )
            );
          },
          handleClick: (view, pos) => {
            const found = marksOf(view.state).marked.find(
              (one) => one.from <= pos && pos <= one.to
            );
            if (found === undefined || holder?.choose === null) {
              return false;
            }
            holder?.choose(found.id);
            return false;
          },
        },
      }),
    ];
  },
});
