import { Button } from "@grasp-os/ui/components/button";
import {
  ChevronDownIcon,
  Icon,
  SparklesIcon,
  TextIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { posToDOMRect, useEditorState } from "@tiptap/react";
import type { ChainedCommands, Editor } from "@tiptap/react";
import { position } from "@ui-sdk/core";
import { useEffect, useRef, useState } from "react";

import { useKindWords } from "./slash-menu.tsx";
import { editorStyles } from "./styles.ts";
import {
  keepSelection,
  LinkField,
  LinkMark,
  Marks,
  putLink,
  readFormat,
  runOn,
} from "./toolbar.tsx";

// The bubble bar: a small popup over the selected words while the
// document may be written. First Ask AI (where the document has writing
// help), in Grasp's evergreen; then, past a hairline, the kind of block
// the words are in (Turn into), the marks they can take and a link. It
// stands in the top layer, placed against the selection and grown from
// it, and never takes the words' selection: a press keeps the focus in
// the document. Escape returns to the words.

/** The kinds of block the words can be turned into, and how. */
const turnKinds = [
  ["paragraph", (chain: ChainedCommands) => chain.setParagraph()],
  ["heading1", (chain: ChainedCommands) => chain.setHeading({ level: 1 })],
  ["heading2", (chain: ChainedCommands) => chain.setHeading({ level: 2 })],
  ["heading3", (chain: ChainedCommands) => chain.setHeading({ level: 3 })],
  ["bulletList", (chain: ChainedCommands) => chain.toggleBulletList()],
  ["orderedList", (chain: ChainedCommands) => chain.toggleOrderedList()],
  ["taskList", (chain: ChainedCommands) => chain.toggleTaskList()],
  ["blockquote", (chain: ChainedCommands) => chain.toggleBlockquote()],
  ["codeBlock", (chain: ChainedCommands) => chain.toggleCodeBlock()],
] as const;

/** The kinds of block the bubble turns words into. */
type TurnKind = (typeof turnKinds)[number][0];

const headingKinds = ["heading1", "heading2", "heading3"] as const;

/** The kind of block the selection starts in, by the slash menu's name of it. */
const kindNow = (state: ReturnType<typeof readFormat>): TurnKind => {
  const heading =
    state.heading === undefined ? undefined : headingKinds[state.heading - 1];
  if (heading !== undefined) {
    return heading;
  }
  if (state.tasks) {
    return "taskList";
  }
  if (state.bullets) {
    return "bulletList";
  }
  if (state.numbers) {
    return "orderedList";
  }
  return state.quote ? "blockquote" : "paragraph";
};

const read = ({ editor }: { editor: Editor }) => ({
  ...readFormat({ editor }),
  shown: editor.isEditable && !editor.state.selection.empty && editor.isFocused,
});

/** The selection, as an anchor read on every check, so the bar follows it. */
const selectionAnchor = (editor: Editor) => ({
  getBoundingClientRect: () => {
    const { from, to } = editor.state.selection;
    return posToDOMRect(editor.view, from, to);
  },
});

/** A ref's cleanup when it placed nothing. */
const holdNothing = () => {
  // Nothing was placed.
};

/** Places the bar in the top layer over the selection, as a ref callback; stops when it leaves. */
const placeOver =
  (editor: Editor, keep: (place: (() => void) | null) => void) =>
  (bar: HTMLDivElement | null) => {
    if (bar === null) {
      return holdNothing;
    }
    if (!bar.matches(":popover-open")) {
      bar.showPopover();
    }
    const placed = position(selectionAnchor(editor), bar, {
      side: "top",
      align: "center",
      sideOffset: 8,
    });
    keep(() => {
      placed.place();
    });
    return () => {
      placed();
      keep(null);
    };
  };

export const BubbleBar = ({
  editor,
  onAskAi,
}: {
  editor: Editor;
  /** Opens Grasp's prompt at the selection; none where the document has no writing help. */
  onAskAi?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const kindWords = useKindWords();
  const state = useEditorState({ editor, selector: read });
  const [inside, setInside] = useState(false);
  const [linking, setLinking] = useState(false);
  const [turning, setTurning] = useState(false);
  const place = useRef<(() => void) | null>(null);
  // A new selection under an open bar: it moves to it.
  useEffect(() => {
    place.current?.();
  });
  if (!state.shown && !inside) {
    return null;
  }
  const kindName = kindWords[kindNow(state)];
  return (
    <div
      aria-label={t`Format the selection`}
      data-slot="document-editor-bubble-bar"
      onBlur={(event) => {
        if (!(
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )) {
          setInside(false);
          setLinking(false);
          setTurning(false);
        }
      }}
      onFocus={() => {
        setInside(true);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          setInside(false);
          setLinking(false);
          setTurning(false);
          editor.commands.focus();
        }
      }}
      onMouseDown={keepSelection}
      popover="manual"
      ref={placeOver(editor, (next) => {
        place.current = next;
      })}
      role="toolbar"
      tabIndex={-1}
      {...stylex.props(editorStyles.popup, editorStyles.bubble)}
    >
      {linking ? (
        <LinkField
          onDone={(href) => {
            setLinking(false);
            setInside(false);
            putLink(editor, href);
          }}
        />
      ) : null}
      {turning
        ? turnKinds.map(([kind, step]) => (
            <Button
              aria-pressed={kindNow(state) === kind}
              key={kind}
              onClick={() => {
                setTurning(false);
                setInside(false);
                runOn(editor, step)();
              }}
              size="xs"
              variant="ghost"
            >
              {kindWords[kind]}
            </Button>
          ))
        : null}
      {linking || turning ? null : (
        <>
          {onAskAi === undefined ? null : (
            <>
              <Button
                onClick={() => {
                  setInside(false);
                  onAskAi();
                }}
                size="xs"
              >
                <Icon icon={SparklesIcon} />
                {t`Ask AI`}
              </Button>
              <span
                aria-hidden="true"
                {...stylex.props(editorStyles.divider)}
              />
            </>
          )}
          <Button
            aria-label={t`Turn into: ${kindName}`}
            onClick={() => {
              setTurning(true);
            }}
            size="xs"
            variant="ghost"
          >
            <Icon icon={TextIcon} />
            {kindName}
            <Icon icon={ChevronDownIcon} />
          </Button>
          <Marks editor={editor} state={state} />
          <LinkMark
            active={state.link}
            editor={editor}
            onAsk={() => {
              setLinking(true);
            }}
          />
        </>
      )}
    </div>
  );
};
