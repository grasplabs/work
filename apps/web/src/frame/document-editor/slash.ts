import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Extension } from "@tiptap/react";
import type { ChainedCommands, Editor } from "@tiptap/react";

// The slash menu's keys and state (slash-menu.tsx draws it), after
// Damsko's editor: `/` at the start of a block or after a space opens the
// kinds a block can be, the letters after it filter them, ↑ and ↓ move
// through them, Enter or Tab puts the kind in place of `/` and its
// letters, and Escape leaves what was typed. First of all, where the
// document has writing help, Ask Grasp AI (`/ai`), which opens the prompt
// (ai-command.tsx) in place of `/` and its letters. The caret stays in the
// document all along: the list is named to a screen reader through the
// document's own aria-activedescendant.

/** The kinds a block can be made, in the menu's order. */
export const blockKinds = [
  "askAi",
  "paragraph",
  "heading1",
  "heading2",
  "heading3",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "codeBlock",
  "callout",
  "details",
  "table",
  "divider",
] as const;
export type BlockKind = (typeof blockKinds)[number];

/** Each kind's name, in the page's language. */
export type KindWords = Readonly<Record<BlockKind, string>>;

/** What the React side hands the keys: the kinds' names, the list's id once drawn, and Ask Grasp AI. */
export class SlashHolder {
  words: KindWords;
  listId = "";
  /** Opens the writing help's prompt at the caret; none where the document has no writing help. */
  askAi: (() => void) | null = null;
  constructor(words: KindWords) {
    this.words = words;
  }
  /** The kinds' names in the page's language now, and the drawn list's id. */
  set(words: KindWords, listId: string): void {
    this.words = words;
    this.listId = listId;
  }
  /** Ask Grasp AI's prompt now: none where the document has no writing help. */
  setAskAi(askAi: (() => void) | null): void {
    this.askAi = askAi;
  }
}

/** Where the menu stands: the `/` and the caret, what is typed after it, and the chosen row. */
export interface SlashState {
  active: boolean;
  from: number;
  to: number;
  query: string;
  index: number;
  /** A `/` Escape was pressed after: it stays closed until a new one is typed. */
  dismissed: number | null;
}

const closed: SlashState = {
  active: false,
  from: 0,
  to: 0,
  query: "",
  index: 0,
  dismissed: null,
};

export const slashKey = new PluginKey<SlashState>("document-editor-slash");

/** The kinds whose name holds the letters typed; Ask Grasp AI only where there is writing help (`ai`). */
export const kindsFor = (
  words: KindWords,
  query: string,
  ai: boolean
): BlockKind[] => {
  const wanted = query.toLocaleLowerCase();
  return blockKinds.filter(
    (kind) =>
      (kind !== "askAi" || ai) &&
      words[kind].toLocaleLowerCase().includes(wanted)
  );
};

/** An option's id: the list's id and the row. */
export const optionId = (listId: string, index: number): string =>
  `${listId}-option-${String(index)}`;

/** `/` and the letters after it, just before an empty caret in a text block (not in code). */
const typed = (state: EditorState) => {
  const { selection } = state;
  const { $from } = selection;
  if (
    !selection.empty ||
    !$from.parent.isTextblock ||
    $from.parent.type.spec.code === true
  ) {
    return null;
  }
  const before = $from.parent.textBetween(
    0,
    $from.parentOffset,
    undefined,
    "￼"
  );
  const found = /(?:^|\s)\/(?<query>[^\s/￼]{0,24})$/u.exec(before);
  const query = found?.groups?.query;
  return query === undefined
    ? null
    : { from: $from.pos - query.length - 1, to: $from.pos, query };
};

const next = (
  tr: Transaction,
  last: SlashState,
  state: EditorState
): SlashState => {
  const meta: unknown = tr.getMeta(slashKey);
  const at = typed(state);
  const dismissed =
    last.dismissed === null ? null : tr.mapping.map(last.dismissed);
  if (at === null) {
    return closed;
  }
  if (typeof meta === "object" && meta !== null) {
    if (Reflect.get(meta, "dismiss") === true) {
      return { ...closed, dismissed: at.from };
    }
    const index: unknown = Reflect.get(meta, "index");
    if (typeof index === "number") {
      return { ...last, index };
    }
  }
  if (dismissed === at.from) {
    return { ...closed, dismissed };
  }
  return {
    active: true,
    ...at,
    index: at.query === last.query && last.active ? last.index : 0,
    dismissed: null,
  };
};

/** What making a block of `kind` does, after `/` and its letters are gone. */
const kindStep = (
  chain: ChainedCommands,
  kind: Exclude<BlockKind, "askAi">
): ChainedCommands => {
  const steps: Record<Exclude<BlockKind, "askAi">, () => ChainedCommands> = {
    paragraph: () => chain.setParagraph(),
    heading1: () => chain.setHeading({ level: 1 }),
    heading2: () => chain.setHeading({ level: 2 }),
    heading3: () => chain.setHeading({ level: 3 }),
    bulletList: () => chain.toggleBulletList(),
    orderedList: () => chain.toggleOrderedList(),
    taskList: () => chain.toggleTaskList(),
    blockquote: () => chain.toggleBlockquote(),
    codeBlock: () => chain.setCodeBlock(),
    callout: () => chain.wrapIn("callout"),
    details: () =>
      chain.setDetails().updateAttributes("details", { open: true }),
    table: () => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
    divider: () => chain.setHorizontalRule(),
  };
  return steps[kind]();
};

/** Puts a kind in place of `/` and its letters; Ask Grasp AI opens the prompt there. */
export const pickKind = (
  editor: Editor,
  range: { from: number; to: number },
  kind: BlockKind,
  holder: SlashHolder
): boolean => {
  const cleared = editor
    .chain()
    .focus()
    .deleteRange({ from: range.from, to: range.to });
  if (kind === "askAi") {
    const ran = cleared.run();
    holder.askAi?.();
    return ran;
  }
  return kindStep(cleared, kind).run();
};

/** The keys of the slash menu, and the list named on the document. */
export const SlashKeys = Extension.create<{ holder: SlashHolder | null }>({
  name: "slashKeys",
  addOptions() {
    return { holder: null };
  },
  addProseMirrorPlugins() {
    const { editor } = this;
    const { holder } = this.options;
    return [
      new Plugin<SlashState>({
        key: slashKey,
        state: {
          init: () => closed,
          apply: (tr, last, _old, state) => next(tr, last, state),
        },
        props: {
          handleKeyDown: (view, event) => {
            const state = slashKey.getState(view.state);
            if (state?.active !== true || holder === null) {
              return false;
            }
            const kinds = kindsFor(
              holder.words,
              state.query,
              holder.askAi !== null
            );
            const dismiss = () => {
              view.dispatch(
                view.state.tr
                  .setMeta(slashKey, { dismiss: true })
                  .setMeta("addToHistory", false)
              );
              return true;
            };
            const move = (by: number) => {
              if (kinds.length > 0) {
                view.dispatch(
                  view.state.tr
                    .setMeta(slashKey, {
                      index: (state.index + by + kinds.length) % kinds.length,
                    })
                    .setMeta("addToHistory", false)
                );
              }
              return true;
            };
            const pick = () => {
              const kind = kinds[state.index];
              return kind === undefined
                ? dismiss()
                : pickKind(editor, state, kind, holder);
            };
            const keys: Record<string, (() => boolean) | undefined> = {
              ArrowDown: () => move(1),
              ArrowUp: () => move(-1),
              Enter: pick,
              Tab: pick,
              Escape: dismiss,
            };
            const act = keys[event.key];
            return act === undefined ? false : act();
          },
          // The list, named on the document itself: the caret never leaves it.
          attributes: (state): Record<string, string> => {
            const slash = slashKey.getState(state);
            if (
              slash?.active !== true ||
              holder === null ||
              holder.listId === ""
            ) {
              return {};
            }
            const found =
              kindsFor(holder.words, slash.query, holder.askAi !== null)
                .length > 0;
            return {
              "aria-controls": holder.listId,
              "aria-autocomplete": "list",
              ...(found
                ? {
                    "aria-activedescendant": optionId(
                      holder.listId,
                      slash.index
                    ),
                  }
                : {}),
            };
          },
        },
      }),
    ];
  },
});
