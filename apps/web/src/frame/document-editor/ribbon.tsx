import { Button } from "@grasp-os/ui/components/button";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  CheckIcon,
  CodeIcon,
  Icon,
  ItalicIcon,
  ListChecksIcon,
  ListIcon,
  Maximize2Icon,
  MinusIcon,
  RedoIcon,
  SparklesIcon,
  TableIcon,
  UnderlineIcon,
  UndoIcon,
  BoldIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import { useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import type { DocumentEditorHandle } from "./editor-handle.ts";
import {
  HighlighterIcon,
  NumberedListIcon,
  QuoteIcon,
  StrikethroughIcon,
} from "./icons.ts";
import { editorStyles } from "./styles.ts";
import {
  BlockKind,
  Divider,
  keepSelection,
  LinkField,
  LinkMark,
  Mark,
  putLink,
  readFormat,
  runOn,
} from "./toolbar.tsx";

// The document's ribbon: one calm row of 36px, always there while the
// document may be written, docked flush under the page's bar (the Artifact
// workspace's `ribbon`), never over the page and never hidden behind a
// button. Left to right, between hairlines: Undo and Redo; the block's
// style (text or a heading); bold, italic, underline, strike and code;
// highlight; the lists (bullets, numbers, a checklist); what may be put in
// (a table, a quote, a link, a divider). At its end Grasp's writing help,
// Ask AI (⌘J) and Check writing (⇧⌘K), where there is any; the page's
// width (Full width); and whether it is saved, as the page says it. It is
// drawn outside the editor and acts on it through the page's handle
// (editor-handle.ts), hearing the editor come and go; a press keeps the
// caret and the selection in the document.
//
//   <DocumentRibbon handle={handle} fullWidth={wide} onFullWidthChange={setWide} status={saved} />

/** What the ribbon holds besides the editor's own controls. */
interface RibbonProps {
  /** How the page acts on its editor (editor-handle.ts). */
  handle: DocumentEditorHandle;
  /** Whether the page's column runs the canvas's whole width. */
  fullWidth: boolean;
  onFullWidthChange: (fullWidth: boolean) => void;
  /** Whether it is saved, in a few quiet words ("Saved", "Saving…"), and Save while it has changes. */
  status?: ReactNode;
}

/** The ribbon's controls for the editor drawn now. */
const Controls = ({
  editor,
  handle,
  askable,
  fullWidth,
  onFullWidthChange,
  status,
}: Omit<RibbonProps, "handle"> & {
  editor: Editor;
  handle: DocumentEditorHandle;
  /** Whether the editor has writing help. */
  askable: boolean;
}) => {
  const { t } = useLingui();
  const state = useEditorState({ editor, selector: readFormat });
  const [linking, setLinking] = useState(false);
  return (
    <>
      <span {...stylex.props(editorStyles.ribbonGroup)}>
        <Button
          aria-keyshortcuts="Meta+Z Control+Z"
          aria-label={t`Undo`}
          onClick={runOn(editor, (chain) => chain.undo())}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={UndoIcon} />
        </Button>
        <Button
          aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z"
          aria-label={t`Redo`}
          onClick={runOn(editor, (chain) => chain.redo())}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={RedoIcon} />
        </Button>
      </span>
      <Divider />
      <BlockKind editor={editor} heading={state.heading} />
      <Divider />
      <span {...stylex.props(editorStyles.ribbonGroup)}>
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
      </span>
      <Divider />
      <Mark
        icon={HighlighterIcon}
        label={t`Highlight`}
        onPress={runOn(editor, (chain) => chain.toggleHighlight())}
        pressed={state.highlight}
      />
      <Divider />
      <span {...stylex.props(editorStyles.ribbonGroup)}>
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
      </span>
      <Divider />
      <span {...stylex.props(editorStyles.ribbonGroup)}>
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
        <Mark
          icon={QuoteIcon}
          label={t`Quote`}
          onPress={runOn(editor, (chain) => chain.toggleBlockquote())}
          pressed={state.quote}
        />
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
        <Button
          aria-label={t`Insert a divider`}
          onClick={runOn(editor, (chain) => chain.setHorizontalRule())}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={MinusIcon} />
        </Button>
      </span>
      <span {...stylex.props(editorStyles.ribbonGroup, editorStyles.ribbonEnd)}>
        {askable ? (
          <>
            <Button
              aria-keyshortcuts="Meta+J Control+J"
              onClick={() => {
                handle.askAi();
              }}
              size="xs"
              variant="ghost"
            >
              <Icon icon={SparklesIcon} />
              {t`Ask AI`}
            </Button>
            <Button
              aria-keyshortcuts="Meta+Shift+K Control+Shift+K"
              onClick={() => {
                handle.check();
              }}
              size="xs"
              variant="ghost"
            >
              <Icon icon={CheckIcon} />
              {t`Check writing`}
            </Button>
            <Divider />
          </>
        ) : null}
        <Toggle
          aria-label={t`Full width`}
          onPressedChange={onFullWidthChange}
          pressed={fullWidth}
          size="xs"
        >
          <Icon icon={Maximize2Icon} />
        </Toggle>
        {status}
      </span>
    </>
  );
};

/** The document's ribbon (see the file's head): its row, its controls once the editor is drawn. */
export const DocumentRibbon = ({
  handle,
  fullWidth,
  onFullWidthChange,
  status,
}: RibbonProps) => {
  const { t } = useLingui();
  const editor = useSyncExternalStore(
    handle.subscribe,
    () => handle.editor,
    () => null
  );
  const askable = useSyncExternalStore(
    handle.subscribe,
    () => handle.canAskAi,
    () => false
  );
  return (
    <div
      aria-label={t`Formatting`}
      data-slot="document-ribbon"
      onMouseDown={keepSelection}
      role="toolbar"
      tabIndex={-1}
      {...stylex.props(editorStyles.ribbon)}
    >
      {editor === null ? null : (
        <Controls
          askable={askable}
          editor={editor}
          fullWidth={fullWidth}
          handle={handle}
          onFullWidthChange={onFullWidthChange}
          status={status}
        />
      )}
    </div>
  );
};
