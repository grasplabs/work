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
  ChevronDownIcon,
  CodeIcon,
  Icon,
  ItalicIcon,
  LinkIcon,
  TextIcon,
  UnderlineIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ChainedCommands, Editor } from "@tiptap/react";
import { useState } from "react";
import type { MouseEvent } from "react";

import { HighlighterIcon, StrikethroughIcon } from "./icons.ts";
import { editorStyles } from "./styles.ts";

// The parts the document editor's bars share: the ribbon docked under the
// page's bar (ribbon.tsx) and the bubble over a selection (bubble-bar.tsx).
// What they read of the editor, a mark's toggle, the marks, the block's
// kind, and the link's field. Quiet ghost controls; a press keeps the
// caret and the selection in the document.

/** What the bars need to know of the editor, read again on each change. */
export const readFormat = ({ editor }: { editor: Editor }) => ({
  bold: editor.isActive("bold"),
  italic: editor.isActive("italic"),
  underline: editor.isActive("underline"),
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

/** The marks every bar offers: bold, italic, underline, strike, code and highlight. */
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
        icon={UnderlineIcon}
        label={t`Underline`}
        onPress={runOn(editor, (chain) => chain.toggleUnderline())}
        pressed={state.underline}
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

/** A hairline between a bar's groups. */
export const Divider = () => (
  <span aria-hidden="true" {...stylex.props(editorStyles.divider)} />
);

/** The block's kind: Text, or a heading of its level. */
export const BlockKind = ({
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
