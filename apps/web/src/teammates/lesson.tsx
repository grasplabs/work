import type {
  Lesson,
  Profile as OpenTeammate,
} from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { prose } from "@grasp-os/ui/components/diff-viewer-diff";
import type { ProsePiece } from "@grasp-os/ui/components/diff-viewer-diff";
import { Heading } from "@grasp-os/ui/components/heading";
import { useI18n } from "@grasp-os/ui/lib/i18n";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { surface } from "../home/home-mail-styles.ts";
import { look } from "./look-styles.ts";
import { Failed } from "./parts.tsx";
import { useChange } from "./use-change.ts";

const styles = stylex.create({
  root: { gap: space["2"], padding: space["4"] },
  rule: { margin: 0, overflowWrap: "anywhere" },
  // As DiffViewer marks prose: a line under or through it too, never the colour alone.
  marked: {
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    color: colors.foreground,
  },
  added: {
    backgroundColor: colors.diffViewerAddedWord,
    textDecoration: "underline",
    textDecorationColor: colors.success,
    textUnderlineOffset: space["1"],
  },
  removed: {
    backgroundColor: colors.diffViewerRemovedWord,
    textDecoration: "line-through",
    textDecorationColor: colors.destructive,
  },
  said: { flexWrap: "wrap" },
  // Always there, so what came of the answer is said; before that it takes no gap.
  answer: {
    marginInlineEnd: { default: null, ":empty": `calc(-1 * ${space["2"]})` },
  },
});

const countWords = (text: string) => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;

/** What changes between two sentences; undefined where most words do, as marks all over say less than none. */
const changesOf = (before: string, after: string) => {
  const pieces = prose(before, after);
  const kept = pieces
    .filter(({ kind }) => kind === "same")
    .reduce((sum, { text }) => sum + countWords(text), 0);
  return kept * 2 < Math.max(countWords(before), countWords(after))
    ? undefined
    : pieces;
};

/** One of the two sentences, with the words marked that only it has. */
const Marked = ({
  pieces,
  only,
}: {
  pieces: ProsePiece[];
  only: "added" | "removed";
}) => {
  const { diffViewer: words } = useI18n();
  const Tag = only === "added" ? "ins" : "del";
  return pieces
    .filter(({ kind }) => kind === "same" || kind === only)
    .map(({ kind, text }, index) =>
      kind === "same" ? (
        text
      ) : (
        // A piece has no id; its place in the sentence is its key, and pieces never reorder.
        <Tag key={index} {...stylex.props(styles.marked, styles[only])}>
          <span {...stylex.props(visuallyHidden)}>{words[only]}: </span>
          {text}
        </Tag>
      )
    );
};

/** A line of the playbook that a correction taught, asked about under the work it was made to. */
export type Asked = Lesson & { draftId: string };

/**
 * What a teammate asks its owner, whether to always do as they corrected
 * it, and what became of their answer; null while there is neither.
 */
export const useLesson = (
  { teammateId, generation, name }: OpenTeammate,
  asked: Asked | undefined
): ReactNode => {
  const { busy, failure, change } = useChange();
  const [answer, setAnswer] = useState<Asked & { keep: boolean }>();
  // What it asks next takes the place of the answer to the one before.
  const answered =
    asked === undefined || asked.draftId === answer?.draftId
      ? answer
      : undefined;
  const lesson = answered ?? asked;
  if (lesson === undefined) {
    return null;
  }
  const { draftId, rule, replaces } = lesson;
  const changes = replaces === null ? undefined : changesOf(replaces, rule);
  const replaced =
    changes === undefined ? (
      replaces
    ) : (
      <Marked only="removed" pieces={changes} />
    );
  const say = async (keep: boolean) => {
    await change(async ({ teammates }) => {
      await teammates.learn({
        teammateId,
        generation,
        draftId,
        rule,
        replaces,
        keep,
      });
      setAnswer({ draftId, rule, replaces, keep });
    });
  };
  const button = (keep: boolean, words: ReactNode, first = false) => (
    <Button
      disabled={busy}
      focusableWhenDisabled
      onClick={() => {
        void say(keep);
      }}
      size="sm"
      variant={first ? "default" : "outline"}
    >
      {words}
    </Button>
  );
  return (
    <section
      {...stylex.props(look.stack, surface.block, surface.raised, styles.root)}
    >
      <Heading level={2} size="2xs">
        <Trans>Should {name} always do this?</Trans>
      </Heading>
      <p {...stylex.props(look.small, styles.rule)}>
        {changes === undefined ? (
          rule
        ) : (
          <Marked only="added" pieces={changes} />
        )}
      </p>
      {replaced === null ? null : (
        <p {...stylex.props(look.small, look.muted, styles.rule)}>
          <Trans>In place of: {replaced}</Trans>
        </p>
      )}
      <div {...stylex.props(look.row, styles.said)}>
        <output {...stylex.props(look.small, look.muted, styles.answer)}>
          {answered?.keep === true ? (
            <Trans>{name} does this from now on.</Trans>
          ) : null}
          {answered?.keep === false ? (
            <Trans>{name} won’t ask this again.</Trans>
          ) : null}
        </output>
        {answered === undefined ? (
          <>
            {button(true, <Trans>Yes, always</Trans>, true)}
            {button(false, <Trans>No</Trans>)}
          </>
        ) : null}
        {answered?.keep === true ? button(false, <Trans>Undo</Trans>) : null}
      </div>
      <Failed why={failure} />
    </section>
  );
};
