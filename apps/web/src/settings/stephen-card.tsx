import type { ToolClassAudience } from "@grasp-os/shared/connect";
import type { StephenReach } from "@grasp-os/shared/stephen-reach";
import type { StephenWeek } from "@grasp-os/shared/stephen-requests";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import {
  FieldGroup,
  FieldLegend,
  FieldSet,
} from "@grasp-os/ui/components/field";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { colors, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouteContext } from "@tanstack/react-router";
import { useState } from "react";

import { SectionCard } from "../agents/section-card.tsx";
import { FactRow, SettingRow } from "../agents/setting-row.tsx";
import { setActiveChat } from "../chat/active-chat.ts";
import { openChat } from "../chat/chat-layout.ts";
import { readChoice, resolveChoice } from "../chat/model-choice.ts";
import type { Session } from "../core.ts";
import { formatNumber, formatPercent } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { AudienceControl, audienceOf, chosenOf } from "./stephen-audience.tsx";

// Stephen himself, on top of Settings › Stephen, as the prototype's
// `components/stephen/stephen-card.tsx`: his name, whether he is on
// outside Grasp, who can talk to him wherever they reach him, how he is
// doing (core's `stephenRequests.week`), and what five or more people
// asked that he did not know, with the role to ask. Counts only: never
// what anyone wrote, and never per person.

const styles = stylex.create({
  // People who asked, a bar per week, along the row's end.
  bars: {
    display: "flex",
    alignItems: "flex-end",
    gap: space["1"],
    height: space["10"],
    flexShrink: 0,
  },
  bar: {
    width: space["3"],
    borderRadius: radius.sm,
    backgroundColor: colors.subtleForeground,
  },
  // This week, in ink.
  barNow: { backgroundColor: colors.foreground },
  // The switch and the words that say how he stands, in the card's head.
  state: { display: "inline-flex", alignItems: "center", gap: space["3"] },
});

/** A bar's height by its share of the tallest week, from the spacing scale. */
const barHeights = stylex.create({
  h1: { height: space["1"] },
  h2: { height: space["2"] },
  h3: { height: space["3"] },
  h4: { height: space["4"] },
  h5: { height: space["5"] },
  h6: { height: space["6"] },
  h7: { height: space["7"] },
  h8: { height: space["8"] },
  h10: { height: space["10"] },
});

const barSteps = [
  barHeights.h1,
  barHeights.h2,
  barHeights.h3,
  barHeights.h4,
  barHeights.h5,
  barHeights.h6,
  barHeights.h7,
  barHeights.h8,
  barHeights.h10,
] as const;

/** The step of a week's bar: its share of the tallest week. */
const barStep = (people: number, most: number) =>
  barSteps[Math.round((people / most) * (barSteps.length - 1))];

/** People who asked him something, a bar per week, this week in ink. The words beside it say the numbers. */
const WeekBars = ({ weeks }: { weeks: StephenWeek["weeks"] }) => {
  const most = Math.max(1, ...weeks.map(({ people }) => people));
  return (
    <div aria-hidden="true" {...stylex.props(styles.bars)}>
      {weeks.map((each, index) => (
        <span
          key={each.week}
          {...stylex.props(
            styles.bar,
            barStep(each.people, most),
            index === weeks.length - 1 && styles.barNow
          )}
        />
      ))}
    </div>
  );
};

/** How he is doing: who asked him this week against who can, and the share of questions he answered. */
const Usage = ({ week }: { week: StephenWeek }) => {
  const { t } = useLingui();
  if (week.questions === 0) {
    return (
      <Empty size="sm">
        <EmptyHeader>
          <EmptyDescription>{t`Nobody asked him anything yet.`}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const asked = formatNumber(week.asked);
  const reach = formatNumber(week.reach);
  const share = formatPercent(week.answeredShare ?? 0);
  const answered = formatNumber(week.answered);
  const questions = formatNumber(week.questions);
  return (
    <FactRow
      help={t`${share} of questions answered · 30 days`}
      info={t`${answered} of ${questions} questions`}
      label={t`${asked} of ${reach} asked him this week`}
    >
      <WeekBars weeks={week.weeks} />
    </FactRow>
  );
};

/**
 * Asks Grasp, in a new chat in the corner, what `prompt` says, with the
 * model and effort `userId` last chose; null, making no chat, when no
 * model is set up to ask with.
 */
const askGrasp = async (
  session: Session,
  userId: string,
  title: string,
  prompt: string
): Promise<string | null> => {
  const { models, efforts } = await session.chats.offered();
  if (models.length === 0) {
    return null;
  }
  const { model, effort } = resolveChoice(models, efforts, readChoice(userId));
  // A chat the page names, which the question makes (`ChatStart`).
  const chatId = crypto.randomUUID();
  const key = crypto.randomUUID();
  await session.chats.send(chatId, {
    text: prompt,
    model,
    ...(effort === undefined ? {} : { effort }),
    key,
    start: { key, title },
  });
  return chatId;
};

/**
 * Asks Grasp in the corner chat, in a chat of its own named `title`, and
 * opens it; resolves whether it was asked.
 */
const useAskGrasp = () => {
  const { t } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const { busy, failure, run } = useCoreAction();
  const [noModel, setNoModel] = useState(false);
  const ask = async (title: string, prompt: string): Promise<boolean> => {
    setNoModel(false);
    const chatId = await run(
      async (session) => await askGrasp(session, identity.userId, title, prompt)
    );
    if (chatId === null) {
      setNoModel(true);
      return false;
    }
    if (chatId === undefined) {
      return false;
    }
    setActiveChat(chatId);
    openChat();
    return true;
  };
  return {
    busy,
    failure:
      failure ??
      (noModel ? t`No model is set up for this deployment yet.` : undefined),
    ask,
  };
};

/** One question he did not know: how many asked and who knows, and Grasp asks that role in the corner chat. */
const UnknownRow = ({ row }: { row: StephenWeek["unanswered"][number] }) => {
  const { t } = useLingui();
  const { busy, failure, ask } = useAskGrasp();
  const asked = formatNumber(row.people);
  const { wording } = row;
  const { role } = row;
  return (
    <SettingRow
      error={failure}
      help={
        role === null ? t`${asked} asked` : t`${asked} asked · ${role} knows`
      }
      label={wording}
    >
      <Button
        disabled={busy}
        focusableWhenDisabled
        tooltip={busy ? t`Loading…` : undefined}
        onClick={() => {
          void ask(
            wording,
            role === null
              ? t`Five or more people asked Stephen “${wording}” and he didn't know. Who in the company can answer it, so he knows it from now on?`
              : t`Five or more people asked Stephen “${wording}” and he didn't know. Ask the ${role} for the answer, so he knows it from now on.`
          );
        }}
        size="sm"
        variant="outline"
      >
        {role === null ? t`Ask` : t`Ask the ${role}`}
      </Button>
    </SettingRow>
  );
};

/** Stephen's card: on or paused, who can talk to him, how he is doing, and what he did not know. */
export const StephenCard = ({
  reach,
  week,
  can,
  onReach,
}: {
  reach: StephenReach;
  week: StephenWeek | null;
  can: boolean;
  onReach: (on: boolean, audience: ToolClassAudience) => Promise<void>;
}) => {
  const { t } = useLingui();
  const [pausing, setPausing] = useState(false);
  return (
    <SectionCard
      title={t`Outside Grasp`}
      actions={
        <span {...stylex.props(styles.state)}>
          <Text as="span" size="sm" color="muted">
            {reach.on ? t`On` : t`Paused`}
          </Text>
          <Switch
            checked={reach.on}
            disabled={!can}
            aria-label={t`Stephen outside Grasp`}
            onCheckedChange={(on) => {
              if (on) {
                void onReach(true, reach.audience);
                return;
              }
              setPausing(true);
            }}
          />
        </span>
      }
    >
      <FieldGroup controls="fit">
        <SettingRow label={t`Who can talk to him`}>
          <AudienceControl
            editable={can}
            key={JSON.stringify(reach.audience)}
            label={t`Who can talk to him`}
            offers={["everyone", "teams", "nobody"]}
            teams={reach.teams}
            value={chosenOf(reach.audience)}
            onSave={async (chosen) => {
              await onReach(reach.on, audienceOf(chosen));
            }}
          />
        </SettingRow>
        {week === null ? null : <Usage week={week} />}
      </FieldGroup>
      {week === null || week.unanswered.length === 0 ? null : (
        <FieldSet>
          <FieldLegend variant="label">{t`What he didn’t know`}</FieldLegend>
          <FieldGroup controls="fit">
            {week.unanswered.map((row) => (
              <UnknownRow key={row.question} row={row} />
            ))}
          </FieldGroup>
        </FieldSet>
      )}
      <AlertDialog onOpenChange={setPausing} open={pausing}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Pause Stephen outside Grasp?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>
                He stops answering everywhere outside Grasp, and says so once to
                whoever writes. Grasp’s chat keeps working.
              </Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              onClick={() => {
                void onReach(false, reach.audience);
              }}
              variant="default"
            >
              {t`Pause`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  );
};
