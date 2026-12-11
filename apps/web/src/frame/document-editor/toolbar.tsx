import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Input } from "@grasp-os/ui/components/input";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  BoldIcon,
  ListChecksIcon,
  ChevronDownIcon,
  CodeIcon,
  Icon,
  ItalicIcon,
  ListIcon,
  LinkIcon,
  MinusIcon,
  RedoIcon,
  TableIcon,
  TextIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEditorState } from "@tiptap/react";
import type { ChainedCommands, Editor } from "@tiptap/react";
import { useState } from "react";
import type { MouseEvent } from "react";

import {
  HighlighterIcon,
  NumberedListIcon,
  QuoteIcon,
  StrikethroughIcon,
} from "./icons.ts";
import { editorStyles } from "./styles.ts";

// The document editor's format bar, after Tiptap's Simple Editor: one
// calm row stuck to the top of the page as it scrolls, shown only while
// the document may be written. Undo and Redo; the block's kind (text or
// a heading); the lists; the marks; then a quote, a table and a divider.
// Quiet ghost controls between hairlines; a press keeps the caret and the
// selection in the document. The bubble bar (bubble-bar.tsx) shares its
// marks and its link field.

/** What the bars need to know of the editor, read again on each change. */
export const readFormat = ({ editor }: { editor: Editor }) => ({
  bold: editor.isActive("bold"),
  italic: editor.isActive("italic"),
  strike: editor.isActive("strike"),
  code: editor.isActive("code"),
  highlight: editor.isActive("highlight"),
  link: editor.isActive("link"),
  heading: [1, 2, 3].find((level) => editor.isActive("heading", { level })),
  bullets: editor.isActive("bulletList"),
  numbers: editor.isActive("orderedList"),
  tasks: editor.isActive("taskList"),
  quote: editor.isActive("blockquote"),
});

export type FormatState = ReturnType<typeof readFormat>;

/** Runs a step on the document, the caret kept in it. */
export const runOn =
  (editor: Editor, step: (chain: ChainedCommands) => ChainedCommands) => () => {
    step(editor.chain().focus()).run();
  };

/** A press on a bar keeps the words selected and the focus in the document; a field takes it. */
export const keepSelection = (event: MouseEvent<HTMLElement>) => {
  if (!(event.target instanceof HTMLInputElement)) {
    event.preventDefault();
  }
};

/** One mark or block the bar toggles. */
export const Mark = ({
  icon,
  label,
  pressed,
  onPress,
}: {
  icon: IconData;
  label: string;
  pressed: boolean;
  onPress: () => void;
}) => (
  <Toggle
    aria-label={label}
    onPressedChange={onPress}
    pressed={pressed}
    size="xs"
  >
    <Icon icon={icon} />
  </Toggle>
);

/** The marks every bar offers: bold, italic, strike, code and highlight. */
export const Marks = ({
  editor,
  state,
}: {
  editor: Editor;
  state: FormatState;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Mark
        icon={BoldIcon}
        label={t`Bold`}
        onPress={runOn(editor, (chain) => chain.toggleBold())}
        pressed={state.bold}
      />
      <Mark
        icon={ItalicIcon}
        label={t`Italic`}
        onPress={runOn(editor, (chain) => chain.toggleItalic())}
        pressed={state.italic}
      />
      <Mark
        icon={StrikethroughIcon}
        label={t`Strikethrough`}
        onPress={runOn(editor, (chain) => chain.toggleStrike())}
        pressed={state.strike}
      />
      <Mark
        icon={CodeIcon}
        label={t`Code`}
        onPress={runOn(editor, (chain) => chain.toggleCode())}
        pressed={state.code}
      />
      <Mark
        icon={HighlighterIcon}
        label={t`Highlight`}
        onPress={runOn(editor, (chain) => chain.toggleHighlight())}
        pressed={state.highlight}
      />
    </>
  );
};

/** The field a link's address is written in, in a bar's place: Enter puts it on the words, Escape leaves. */
export const LinkField = ({
  onDone,
}: {
  onDone: (href: string | null) => void;
}) => {
  const { t } = useLingui();
  const [href, setHref] = useState("");
  return (
    <Input
      aria-label={t`Link address`}
      autoFocus
      onBlur={() => {
        onDone(null);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onDone(href.trim() === "" ? null : href.trim());
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onDone(null);
        }
      }}
      onValueChange={setHref}
      placeholder={t`Paste a link`}
      size="sm"
      style={editorStyles.linkField}
      type="url"
      value={href}
    />
  );
};

/** Puts the link `href` on the selected words, or nothing when none was given. */
export const putLink = (editor: Editor, href: string | null) => {
  const chain = editor.chain().focus();
  (href === null
    ? chain
    : chain.extendMarkRange("link").setLink({ href })
  ).run();
};

/** The link's toggle: takes a link off the words, or asks for its address. */
export const LinkMark = ({
  editor,
  active,
  onAsk,
}: {
  editor: Editor;
  active: boolean;
  onAsk: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Mark
      icon={LinkIcon}
      label={t`Link`}
      onPress={() => {
        if (active) {
          editor.chain().focus().extendMarkRange("link").unsetLink().run();
        } else {
          onAsk();
        }
      }}
      pressed={active}
    />
  );
};

const Divider = () => (
  <span aria-hidden="true" {...stylex.props(editorStyles.divider)} />
);

/** The block's kind: Text, or a heading of its level. */
const BlockKind = ({
  editor,
  heading,
}: {
  editor: Editor;
  heading: number | undefined;
}) => {
  const { t } = useLingui();
  const kinds = [
    {
      label: t({ message: "Text", context: "a kind of block" }),
      handleChoose: runOn(editor, (chain) => chain.setParagraph()),
    },
    {
      label: t`Heading 1`,
      handleChoose: runOn(editor, (chain) => chain.setHeading({ level: 1 })),
    },
    {
      label: t`Heading 2`,
      handleChoose: runOn(editor, (chain) => chain.setHeading({ level: 2 })),
    },
    {
      label: t`Heading 3`,
      handleChoose: runOn(editor, (chain) => chain.setHeading({ level: 3 })),
    },
  ];
  const shown = kinds[heading ?? 0]?.label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={t`Block type: ${shown}`} size="xs" variant="ghost">
          <Icon icon={TextIcon} />
          {shown}
          <Icon icon={ChevronDownIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" finalFocus="none">
        {kinds.map((kind) => (
          <DropdownMenuItem key={kind.label} onSelect={kind.handleChoose}>
            {kind.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** The sticky format bar over the document (see the file's head). */
export const Toolbar = ({ editor }: { editor: Editor }) => {
  const { t } = useLingui();
  const state = useEditorState({ editor, selector: readFormat });
  const [linking, setLinking] = useState(false);
  return (
    <div
      aria-label={t`Formatting`}
      data-slot="document-editor-toolbar"
      onMouseDown={keepSelection}
      role="toolbar"
      tabIndex={-1}
      {...stylex.props(editorStyles.toolbar)}
    >
      <Button
        aria-label={t`Undo`}
        onClick={runOn(editor, (chain) => chain.undo())}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={UndoIcon} />
      </Button>
      <Button
        aria-label={t`Redo`}
        onClick={runOn(editor, (chain) => chain.redo())}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={RedoIcon} />
      </Button>
      <Divider />
      <BlockKind editor={editor} heading={state.heading} />
      <Divider />
      <Mark
        icon={ListIcon}
        label={t`Bulleted list`}
        onPress={runOn(editor, (chain) => chain.toggleBulletList())}
        pressed={state.bullets}
      />
      <Mark
        icon={NumberedListIcon}
        label={t`Numbered list`}
        onPress={runOn(editor, (chain) => chain.toggleOrderedList())}
        pressed={state.numbers}
      />
      <Mark
        icon={ListChecksIcon}
        label={t`Checklist`}
        onPress={runOn(editor, (chain) => chain.toggleTaskList())}
        pressed={state.tasks}
      />
      <Divider />
      <Marks editor={editor} state={state} />
      {linking ? (
        <LinkField
          onDone={(href) => {
            setLinking(false);
            putLink(editor, href);
          }}
        />
      ) : (
        <LinkMark
          active={state.link}
          editor={editor}
          onAsk={() => {
            setLinking(true);
          }}
        />
      )}
      <Divider />
      <Mark
        icon={QuoteIcon}
        label={t`Quote`}
        onPress={runOn(editor, (chain) => chain.toggleBlockquote())}
        pressed={state.quote}
      />
      <Button
        aria-label={t`Insert a table`}
        onClick={runOn(editor, (chain) =>
          chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        )}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={TableIcon} />
      </Button>
      <Button
        aria-label={t`Insert a divider`}
        onClick={runOn(editor, (chain) => chain.setHorizontalRule())}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={MinusIcon} />
      </Button>
    </div>
  );
};
