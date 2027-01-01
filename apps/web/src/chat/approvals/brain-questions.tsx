import type { Gap } from "@grasp-os/shared/brain";
import { brainGapTextMaxLength } from "@grasp-os/shared/brain-records";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import type { Session } from "../../core/core.ts";
import { useCoreAction } from "../../core/use-core-action.ts";
import { panelFoot } from "../../frame/panels/open-margin.stylex.ts";
import { FailureLine } from "../failure-line.tsx";
import { groundToBox, ownGround } from "../over-log.tsx";
import { PauseNote, useAnswersPause } from "./answer-pause.tsx";

// The brain's open questions in the brain's chat (GRA-531, GRA-936), as
// in the prototype (`knowledge/brain-chat.tsx`): each to answer there, in
// the person's own words, or to ask the role that can: core delivers the
// question to the members holding that role on the staff list, in their
// inbox, and refuses when nobody can receive it, so "asked" only shows
// once someone was. Both go through core's brain (`brain.answerGap`,
// `brain.askAboutGap`), which decides who may: anyone answers; only the
// company's admins ask, or close one that needs no answer
// (`brain.closeGap`). The buttons follow what core allows, but core is
// what refuses. An answer is the person's own act here: the
// chat's agent only reads the questions, never answers them.

const styles = stylex.create({
  section: {
    display: "grid",
    gap: space["2"],
    maxHeight: "12rem",
    overflowY: "auto",
    borderRadius: "inherit",
    paddingInline: space["3"],
    paddingBlock: space["2"],
  },
  // As wide as the box under it.
  overBox: {
    flexShrink: 0,
    marginInline: { default: panelFoot.room, [media.maxSm]: space["3"] },
  },
  inColumn: {
    marginInline: { default: space["4"], [media.maxSm]: space["3"] },
  },
  list: {
    display: "grid",
    gap: space["3"],
    margin: 0,
    paddingInlineStart: 0,
    listStyleType: "none",
  },
  question: { display: "grid", gap: space["1"] },
  presses: { display: "flex", flexWrap: "wrap", gap: space["1"] },
});

/** The questions nobody has answered or closed yet, in the order the brain keeps them. */
export const openGaps = (gaps: Gap[]): Gap[] =>
  gaps.filter(({ closedAt }) => closedAt === undefined);

/** A question, and what can be done about it. */
const Question = ({
  gap,
  canAsk,
  busy,
  pausedBy,
  onAnswer,
  onAsk,
  onClose,
}: {
  gap: Gap;
  /** Asking its owner, and closing it without an answer: the company's admins. */
  canAsk: boolean;
  busy: boolean;
  /**
   * The line that says Ask and Close wait a moment, while they do: one
   * question was just dealt with, and this one may have moved into its place.
   */
  pausedBy: string | undefined;
  onAnswer: (answer: string) => Promise<boolean>;
  onAsk: () => Promise<void>;
  onClose: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState("");
  const asked = gap.askedAt !== undefined;
  const { owner } = gap;
  const send = async (): Promise<void> => {
    if (await onAnswer(draft)) {
      setWriting(false);
      setDraft("");
    }
  };
  return (
    <li {...stylex.props(styles.question)}>
      <Text as="p" size="sm">
        {gap.question}
      </Text>
      <Text as="p" color="muted" size="xs">
        {asked ? (
          <Trans>For {owner}, who was asked</Trans>
        ) : (
          <Trans>For {owner}</Trans>
        )}
      </Text>
      {writing ? (
        <div {...stylex.props(styles.question)}>
          <Field name={`answer-${gap.id}`}>
            <FieldLabel>{t`Your answer`}</FieldLabel>
            <FieldDescription>{t`Everyone in the company reads your answer, with your name.`}</FieldDescription>
            <Textarea
              disabled={busy}
              maxLength={brainGapTextMaxLength}
              onValueChange={setDraft}
              rows={3}
              value={draft}
            />
          </Field>
          <div {...stylex.props(styles.presses)}>
            <Button
              disabled={busy || draft.trim() === ""}
              onClick={() => {
                void send();
              }}
              size="xs"
            >
              <Trans>Send answer</Trans>
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setWriting(false);
              }}
              size="xs"
              variant="ghost"
            >
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </div>
      ) : (
        <div {...stylex.props(styles.presses)}>
          <Button
            disabled={busy}
            onClick={() => {
              setWriting(true);
            }}
            size="xs"
            variant="outline"
          >
            <Trans>Answer</Trans>
          </Button>
          {canAsk && !asked ? (
            <Button
              aria-describedby={pausedBy}
              disabled={busy || pausedBy !== undefined}
              focusableWhenDisabled={pausedBy !== undefined}
              onClick={() => {
                void onAsk();
              }}
              size="xs"
              variant="outline"
            >
              <Trans>Ask {owner}</Trans>
            </Button>
          ) : null}
          {canAsk ? (
            <Button
              aria-describedby={pausedBy}
              disabled={busy || pausedBy !== undefined}
              focusableWhenDisabled={pausedBy !== undefined}
              onClick={() => {
                void onClose();
              }}
              size="xs"
              variant="ghost"
            >
              <Trans>Close without an answer</Trans>
            </Button>
          ) : null}
        </div>
      )}
    </li>
  );
};

/**
 * The brain's open questions, between the brain chat's thread and its box:
 * nothing while there are none. `onChanged` is told when one was answered or
 * asked about, so the brain is read again.
 */
export const BrainQuestions = ({
  gaps,
  identity,
  inColumn = false,
  onChanged,
}: {
  gaps: Gap[];
  identity: Pick<Identity, "role">;
  /** Matches the composer's full-screen column inset when expanded. */
  inColumn?: boolean;
  onChanged: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  // Once one is asked about or closed, the questions under it move up:
  // Ask and Close hold a moment, so the second press of a double click
  // never deals with the question that took its place (answer-pause.tsx).
  const pause = useAnswersPause();
  const pauseId = useId();
  const pausedBy = pause.held ? pauseId : undefined;
  const open = openGaps(gaps);
  if (open.length === 0) {
    return null;
  }
  const change = async (
    action: (session: Session) => Promise<unknown>
  ): Promise<boolean> => {
    const done = await run(async (session) => {
      await action(session);
      return true;
    });
    if (done !== true) {
      return false;
    }
    pause.hold();
    onChanged();
    return true;
  };
  return (
    <div
      {...stylex.props(
        styles.overBox,
        inColumn && styles.inColumn,
        ownGround,
        groundToBox
      )}
    >
      <section aria-label={t`Open questions`} {...stylex.props(styles.section)}>
        <Text as="p" color="muted" size="xs" weight="medium">
          <Trans>Open questions</Trans>
        </Text>
        <ul {...stylex.props(styles.list)}>
          {open.map((gap) => (
            <Question
              busy={busy}
              canAsk={isAdmin(identity.role)}
              gap={gap}
              key={gap.id}
              pausedBy={pausedBy}
              onAnswer={async (answer) =>
                await change(
                  async (session) =>
                    await session.brain.answerGap(gap.id, answer)
                )
              }
              onAsk={async () => {
                await change(
                  async (session) => await session.brain.askAboutGap(gap.id)
                );
              }}
              onClose={async () => {
                await change(
                  async (session) => await session.brain.closeGap(gap.id)
                );
              }}
            />
          ))}
        </ul>
        {pause.held ? <PauseNote id={pauseId} /> : null}
        <FailureLine>{failure}</FailureLine>
      </section>
    </div>
  );
};
