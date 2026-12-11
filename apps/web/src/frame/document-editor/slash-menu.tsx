import {
  ListChecksIcon,
  ChevronRightIcon,
  CodeIcon,
  HashIcon,
  Icon,
  ListIcon,
  LightbulbIcon,
  MinusIcon,
  SparklesIcon,
  TableIcon,
  TextIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { posToDOMRect, useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import { position } from "@ui-sdk/core";
import { useEffect, useId } from "react";

import { NumberedListIcon, QuoteIcon } from "./icons.ts";
import { kindsFor, optionId, pickKind, slashKey } from "./slash.ts";
import type { BlockKind, KindWords, SlashHolder } from "./slash.ts";
import { editorStyles } from "./styles.ts";

// The slash menu: under the caret once `/` is typed at a block's start
// or after a space, the kinds a block can be, filtered by the letters
// after it (slash.ts holds its keys). It stands in the top layer, placed
// against the `/` and grown from it; a press picks a row without taking
// the focus from the document.

/** Each kind's drawing in the menu. */
const kindIcons: Readonly<Record<BlockKind, IconData>> = {
  askAi: SparklesIcon,
  paragraph: TextIcon,
  heading1: HashIcon,
  heading2: HashIcon,
  heading3: HashIcon,
  bulletList: ListIcon,
  orderedList: NumberedListIcon,
  taskList: ListChecksIcon,
  blockquote: QuoteIcon,
  codeBlock: CodeIcon,
  callout: LightbulbIcon,
  details: ChevronRightIcon,
  table: TableIcon,
  divider: MinusIcon,
};

/** Each kind's name, in the page's language. */
export const useKindWords = (): KindWords => {
  const { t } = useLingui();
  return {
    askAi: t`Ask Grasp AI`,
    paragraph: t({ message: "Text", context: "a kind of block" }),
    heading1: t`Heading 1`,
    heading2: t`Heading 2`,
    heading3: t`Heading 3`,
    bulletList: t`Bulleted list`,
    orderedList: t`Numbered list`,
    taskList: t`Checklist`,
    blockquote: t`Quote`,
    codeBlock: t`Code block`,
    callout: t`Callout`,
    details: t`Collapsible section`,
    table: t`Table`,
    divider: t`Divider`,
  };
};

/** A press on the menu keeps the caret in the document. */
const hold = (event: MouseEvent) => {
  event.preventDefault();
};

/** A ref's cleanup when it placed nothing. */
const holdNothing = () => {
  // Nothing was placed.
};

/** Opens the menu in the top layer under the `/`, as a ref callback; stops placing it when it goes. */
const placeUnder =
  (editor: Editor, from: number) => (menu: HTMLDivElement | null) => {
    if (menu === null) {
      return holdNothing;
    }
    if (!menu.matches(":popover-open")) {
      menu.showPopover();
    }
    menu.addEventListener("mousedown", hold);
    const anchor = {
      getBoundingClientRect: () => posToDOMRect(editor.view, from, from),
    };
    const placed = position(anchor, menu, {
      side: "bottom",
      align: "start",
      sideOffset: 6,
    });
    return () => {
      placed();
      menu.removeEventListener("mousedown", hold);
    };
  };

const read = ({ editor }: { editor: Editor }) => {
  const slash = slashKey.getState(editor.state);
  return {
    active: slash?.active === true && editor.isFocused,
    from: slash?.from ?? 0,
    to: slash?.to ?? 0,
    query: slash?.query ?? "",
    index: slash?.index ?? 0,
  };
};

export const SlashMenu = ({
  editor,
  holder,
}: {
  editor: Editor;
  holder: SlashHolder;
}) => {
  const { t } = useLingui();
  const words = useKindWords();
  const state = useEditorState({ editor, selector: read });
  const listId = useId();
  const kinds = kindsFor(words, state.query, holder.askAi !== null);
  // The keys read the kinds' names and name the list on the document.
  useEffect(() => {
    holder.set(words, listId);
  });
  // The chosen row stays in sight in a short window.
  useEffect(() => {
    if (state.active) {
      document
        .querySelector(`#${CSS.escape(optionId(listId, state.index))}`)
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [state.active, state.index, listId]);
  if (!state.active) {
    return null;
  }
  const { query } = state;
  return (
    <div
      data-slot="document-editor-slash-menu"
      popover="manual"
      ref={placeUnder(editor, state.from)}
      {...stylex.props(editorStyles.popup, editorStyles.menu)}
    >
      {kinds.length === 0 ? (
        <p {...stylex.props(editorStyles.menuNone)}>
          {t`No block called “${query}”`}
        </p>
      ) : (
        <ul
          aria-label={t`Insert a block`}
          id={listId}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-to-interactive-role -- the document's popup list: focus stays in the document, which names the chosen row
          role="listbox"
          {...stylex.props(editorStyles.menuList)}
        >
          {kinds.map((kind, index) => (
            // The keys live in the document (aria-activedescendant names the row).
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
            <li
              aria-selected={index === state.index}
              id={optionId(listId, index)}
              key={kind}
              onClick={() => {
                pickKind(editor, state, kind, holder);
              }}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-to-interactive-role -- as above
              role="option"
              {...stylex.props(
                editorStyles.menuRow,
                index === state.index && editorStyles.menuChosen,
                kind === "askAi" && editorStyles.menuAi
              )}
            >
              <span
                aria-hidden="true"
                {...stylex.props(
                  editorStyles.menuIcon,
                  kind === "askAi" && editorStyles.menuAiIcon
                )}
              >
                <Icon icon={kindIcons[kind]} />
              </span>
              {words[kind]}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
