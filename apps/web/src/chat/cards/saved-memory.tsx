import type {
  BrainMemoryOutcome,
  ChatSavedMemory,
} from "@grasp-os/shared/brain-memories";
import { Button } from "@grasp-os/ui/components/button";
import { BrainIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useCoreAction } from "../../core/use-core-action.ts";
import { formatList } from "../../format.ts";
import { ChatNote } from "../note.tsx";

const styles = stylex.create({
  // That it was remembered, quieter than what was.
  kept: { color: colors.mutedForeground, marginInlineEnd: space["1"] },
  gone: { color: colors.mutedForeground },
  // A note on a row of its own, under the words.
  below: {
    display: "block",
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
});

/** Its statement, and who or what it is about when it isn't the person. */
const SavedText = ({
  saved: { statement, about },
}: {
  saved: ChatSavedMemory;
}) =>
  about === undefined ? (
    statement
  ) : (
    <Trans>
      About {about}: {statement}
    </Trans>
  );

/** What the earlier memories it replaced said: in their place while it is saved, back once it is undone. */
const ReplacedText = ({
  statements,
  restored,
}: {
  statements: readonly string[];
  restored: boolean;
}) => {
  const replaced = formatList(statements);
  return restored ? (
    <Trans>Restored: {replaced}</Trans>
  ) : (
    <Trans>In place of: {replaced}</Trans>
  );
};

/**
 * What a call of `remember` saved, under the answer's words, as the chat's
 * one kind of note (chat/note.tsx): that Grasp remembered it (quiet), what, in
 * the person's own words, and Undo after it. Undo retires the memory
 * (core's `session.brainMemories.forget`): it never becomes current again,
 * and what it replaced is current again. Once undone the note says so and
 * strikes the statement, in the same place; `nothing` (none of theirs in
 * use: erased, expired or never theirs) says it was already gone, which
 * pressing again wouldn't change. Either is said to a screen reader; a
 * failure is said in the note, at once.
 */
export const SavedMemoryLine = ({ saved }: { saved: ChatSavedMemory }) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const [outcome, setOutcome] = useState<BrainMemoryOutcome>();
  const titles: Record<BrainMemoryOutcome, string> = {
    done: t({
      message: "Forgotten",
      comment:
        "Before something Grasp had remembered about the person's work, once they pressed Undo: it is out of Grasp's memory.",
    }),
    nothing: t`Already removed`,
  };
  const undo = async (button: HTMLElement) => {
    const answered = await run(
      async (session) => await session.brainMemories.forget(saved.memory)
    );
    if (answered === undefined) {
      return;
    }
    // Undo goes with the answer; the focus it held stays in the answer
    // (the message, as MessageError gives it back), never the page.
    if (button.contains(document.activeElement)) {
      button.closest<HTMLElement>('[data-slot="message"]')?.focus();
    }
    setOutcome(answered);
    announce(titles[answered]);
  };
  // Gone before Undo: whatever it replaced isn't its to bring back.
  const replaced = outcome === "nothing" ? undefined : saved.replaced;
  return (
    <ChatNote
      action={
        outcome === undefined ? (
          <Button
            onClick={(event) => {
              // Given its status, the Button leaves a press to the
              // page: a second one while Undo works does nothing.
              if (!busy) {
                void undo(event.currentTarget);
              }
            }}
            size="xs"
            status={busy ? "loading" : "idle"}
            variant="ghost"
          >
            <Trans>Undo</Trans>
          </Button>
        ) : undefined
      }
      icon={BrainIcon}
    >
      <span {...stylex.props(styles.kept)}>
        {outcome === undefined
          ? t({
              message: "Remembered",
              comment:
                "Before something Grasp saved to its memory from this chat, such as “The month closes on the fifth.”, with Undo after it.",
            })
          : titles[outcome]}
      </span>{" "}
      {outcome === undefined ? (
        <SavedText saved={saved} />
      ) : (
        <del {...stylex.props(styles.gone)}>
          <SavedText saved={saved} />
        </del>
      )}
      {replaced === undefined ? null : (
        <span {...stylex.props(styles.below)}>
          <ReplacedText restored={outcome === "done"} statements={replaced} />
        </span>
      )}
      {failure === undefined ? null : (
        <span role="alert" {...stylex.props(styles.below)}>
          {failure}
        </span>
      )}
    </ChatNote>
  );
};
