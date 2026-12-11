import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { Kbd } from "@grasp-os/ui/components/kbd";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import {
  CheckIcon,
  Icon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { Editor } from "@tiptap/react";
import { useState } from "react";

import { aiKey } from "./ai-plugin.ts";
import { aiStyles } from "./ai-styles.ts";
import { floatAt } from "./floating.ts";
import { wordDiff } from "./word-diff.ts";
import type { WordDiffPart } from "./word-diff.ts";

// What Grasp wrote, shown at its passage before anything changes: while
// it writes, a quiet pill that says so, with Cancel; once it answered, the
// passage word by word as Grasp would have it (what goes struck through
// in rose, what comes in evergreen; all of it evergreen for a draft or a
// continuation), and under it Accept (Enter, or ⌘Enter while asking for a
// change), Insert below, Try again and Discard (Escape), with a field to
// ask for a change of what was written.

/** Each part with a key of its own: its kind and where it starts. */
const keyed = (parts: readonly WordDiffPart[]) => {
  let at = 0;
  const all: (WordDiffPart & { key: string })[] = [];
  for (const part of parts) {
    all.push({ ...part, key: `${part.kind}-${String(at)}` });
    at += part.text.length;
  }
  return all;
};

/** The range Grasp writes for now, as the cards are placed against it. */
const targetRange = (editor: Editor) => () =>
  aiKey.getState(editor.state) ?? editor.state.selection;

/** The pill while Grasp writes: it says so, and Cancel stops waiting. */
export const WritingPill = ({
  editor,
  onCancel,
}: {
  editor: Editor;
  onCancel: () => void;
}) => {
  const { t } = useLingui();
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- it hears Escape, to cancel
    <div
      aria-live="polite"
      data-slot="document-editor-ai-writing"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      popover="manual"
      ref={floatAt(editor, targetRange(editor))}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- not every screen reader treats <output> as a live region
      role="status"
      {...stylex.props(aiStyles.card, aiStyles.pill)}
    >
      <Shimmer>{t`Writing…`}</Shimmer>
      <Button onClick={onCancel} size="xs" variant="ghost">
        {t`Cancel`}
      </Button>
    </div>
  );
};

/** The suggestion as a diff at its passage, and what may be done with it (see the file's head). */
export const DiffCard = ({
  editor,
  original,
  markdown,
  onAccept,
  onInsertBelow,
  onRetry,
  onDiscard,
  onRefine,
}: {
  editor: Editor;
  /** The passage as it is: empty for a draft. */
  original: string;
  /** Grasp's suggestion, as Markdown. */
  markdown: string;
  onAccept: () => void;
  onInsertBelow: () => void;
  onRetry: () => void;
  onDiscard: () => void;
  onRefine: (instruction: string) => void;
}) => {
  const { t } = useLingui();
  const [followUp, setFollowUp] = useState("");
  const parts = keyed(wordDiff(original, markdown));
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- it hears Escape and Enter, each also a button in it
    <div
      aria-label={t`Grasp's suggestion`}
      data-slot="document-editor-ai-diff"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onDiscard();
        }
        if (event.key !== "Enter" || event.nativeEvent.isComposing) {
          return;
        }
        // ⌘Enter accepts from anywhere; Enter too, but on a button, which
        // does what it says (the empty field lets its Enter through).
        const onButton =
          event.target instanceof Element &&
          event.target.closest("button") !== null;
        if (event.metaKey || event.ctrlKey || !onButton) {
          event.preventDefault();
          onAccept();
        }
      }}
      popover="manual"
      ref={floatAt(editor, targetRange(editor))}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a popover in the top layer, placed against the words it is about; <dialog> can't stand there
      role="dialog"
      {...stylex.props(aiStyles.card, aiStyles.diff)}
    >
      <p
        data-slot="document-editor-ai-diff-text"
        {...stylex.props(aiStyles.diffText)}
      >
        {parts.map((part) => {
          if (part.kind === "removed") {
            return (
              <del key={part.key} {...stylex.props(aiStyles.removed)}>
                {part.text}
              </del>
            );
          }
          if (part.kind === "added") {
            return (
              <ins key={part.key} {...stylex.props(aiStyles.added)}>
                {part.text}
              </ins>
            );
          }
          return <span key={part.key}>{part.text}</span>;
        })}
      </p>
      <div {...stylex.props(aiStyles.actions)}>
        <Button autoFocus onClick={onAccept} size="xs">
          <Icon icon={CheckIcon} />
          {t`Accept`}
          <Kbd>⏎</Kbd>
        </Button>
        {original === "" ? null : (
          <Button onClick={onInsertBelow} size="xs" variant="ghost">
            <Icon icon={PlusIcon} />
            {t`Insert below`}
          </Button>
        )}
        <Button onClick={onRetry} size="xs" variant="ghost">
          <Icon icon={RefreshCwIcon} />
          {t`Try again`}
        </Button>
        <span {...stylex.props(aiStyles.spring)} />
        <Button onClick={onDiscard} size="xs" variant="ghost">
          <Icon icon={XIcon} />
          {t`Discard`}
        </Button>
      </div>
      <Input
        aria-label={t`Ask for a change`}
        onKeyDown={(event) => {
          // An empty field's Enter accepts, as the card's does.
          if (
            event.key === "Enter" &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.nativeEvent.isComposing &&
            followUp.trim() !== ""
          ) {
            event.preventDefault();
            event.stopPropagation();
            onRefine(followUp);
            setFollowUp("");
          }
        }}
        onValueChange={setFollowUp}
        placeholder={t`Make it shorter, more direct…`}
        size="sm"
        value={followUp}
      />
    </div>
  );
};
