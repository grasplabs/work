import { goalOf } from "@grasp-os/shared/routines";
import type { RoutineAnswer, RoutineAsk } from "@grasp-os/shared/routines";
import { ClockIcon, Icon } from "@grasp-os/ui/lib/icons";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { whenText } from "../../teammates/routine-when.ts";
import { useChange } from "../../teammates/use-change.ts";
import { ownTimeZone } from "../../workflows/schedule.ts";
import { CardDisc, CardFoot } from "../cards/chat-card.tsx";
import { FailureLine } from "../failure-line.tsx";
import { ChatNote } from "../note.tsx";
import { PauseNote } from "./answer-pause.tsx";
import type { AnswersPause } from "./answer-pause.tsx";
import { Facts, FoldedText } from "./approval-parts.tsx";
import { DecisionButton } from "./decision-button.tsx";
import { RequestCard } from "./request-card.tsx";

const styles = stylex.create({
  task: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

/**
 * A routine proposed in a chat of the person's (core's
 * chat/routine-proposals.ts): all of it, as a yes keeps it, as the form would,
 * or, of a change, what becomes different; and with which Soul, in any chat but
 * its own. Of a new one's brief its first paragraph shows, which says what they
 * get, and the rest is one press away. A change to a brief shows whole, so that
 * none of it hides, and so does a new one that names there what the chat read.
 */
export const RoutineRequest = ({
  chatId,
  ask: { id, act, was, routine, soul, whole },
  pause,
}: {
  chatId: string;
  ask: RoutineAsk;
  pause: AnswersPause;
}) => {
  const { t, i18n } = useLingui();
  const { busy, failure, change } = useChange();
  const [answered, setAnswered] = useState(false);
  const pauseId = useId();
  const pausedBy = pause.held ? pauseId : undefined;
  const decide = async (approve: boolean) => {
    const taken = await change(async ({ chats }) => {
      await chats.decideRoutine(chatId, id, approve, ownTimeZone());
      return true;
    });
    setAnswered(taken === true);
  };
  const { name } = was ?? routine;
  const when = whenText(routine, i18n);
  const { title, yes } = {
    make: { title: t`New routine`, yes: t`Create` },
    change: { title: t`Change “${name}”`, yes: t`Save` },
    start: { title: t`Switch on “${name}”`, yes: t`Switch on` },
    stop: { title: t`Switch off “${name}”`, yes: t`Switch off` },
    delete: { title: t`Delete “${name}”`, yes: t`Delete` },
  }[act];
  return (
    <RequestCard
      defaultOpen
      label={title}
      lead={title}
      mark={
        <CardDisc>
          <Icon icon={ClockIcon} />
        </CardDisc>
      }
    >
      {pause.held ? <PauseNote id={pauseId} /> : null}
      <Facts
        items={[
          ...(act === "make" || routine.name !== name
            ? [{ id: "name", label: t`Name`, value: routine.name }]
            : []),
          ...(soul === undefined
            ? []
            : [{ id: "soul", label: t`Soul`, value: soul }]),
          ...(was === null || when !== whenText(was, i18n)
            ? [{ id: "when", label: t`When`, value: when }]
            : []),
          ...(routine.task === was?.task
            ? []
            : [
                {
                  id: "task",
                  label: t`Task`,
                  value: (
                    <span {...stylex.props(styles.task)}>
                      <FoldedText
                        start={
                          act === "make" && whole !== true
                            ? goalOf(routine.task)
                            : routine.task
                        }
                        text={routine.task}
                      />
                    </span>
                  ),
                },
              ]),
        ]}
      />
      <FailureLine>{failure}</FailureLine>
      <CardFoot>
        <DecisionButton
          disabled={busy || answered}
          label={t`Decline`}
          onPress={async () => {
            await decide(false);
          }}
          pausedBy={pausedBy}
          variant="ghost"
        >
          <Trans>Decline</Trans>
        </DecisionButton>
        <DecisionButton
          disabled={busy || answered}
          label={yes}
          onPress={async () => {
            await decide(true);
          }}
          pausedBy={pausedBy}
        >
          {yes}
        </DecisionButton>
      </CardFoot>
    </RequestCard>
  );
};

/** That a routine's run had nothing to tell them, where the chat has no answer (core's `nothingNew`). */
export const NothingNewLine = () => (
  <ChatNote icon={ClockIcon} quiet>
    <Trans>Nothing new this time</Trans>
  </ChatNote>
);

/** What became of a routine, done at once or once the person answered, in one line. */
export const RoutineLine = ({
  answer: { act, routine, soul, yes },
}: {
  answer: RoutineAnswer;
}) => {
  const { t, i18n } = useLingui();
  const title = soul === undefined ? routine.name : `${routine.name} · ${soul}`;
  const when = whenText(routine, i18n);
  const done = {
    make: t`Routine created: ${title} · ${when}`,
    change: t`Routine changed: ${title} · ${when}`,
    start: t`Routine switched on: ${title} · ${when}`,
    stop: t`Routine switched off: ${title}`,
    delete: t`Routine deleted: ${title}`,
  }[act];
  return (
    <ChatNote icon={ClockIcon} quiet>
      {yes ? done : t`Request declined`}
    </ChatNote>
  );
};
