import { planDays } from "@grasp-os/shared/onboarding";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { formatList } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { pane } from "./pane.ts";
import { roundsOf } from "./plan.ts";
import { SendPlanForm, useDayWords } from "./send-plan-form.tsx";
import {
  choiceHolds,
  choiceShown,
  heldAmong,
  replanOf,
  unchangedFrom,
} from "./send-plan.ts";
import type { SendChoice } from "./send-plan.ts";
import { CardStep } from "./setup-card.tsx";
import { planDraft } from "./setup-drafts.ts";
import { refreshWhileBusy, useRefresh } from "./step-parts.ts";
import type { StepProps } from "./step-parts.ts";
import { useAnswer } from "./step-voice.tsx";
import { firstDayFixed } from "./unsaved.ts";

// When the interviews start, and the message the admin sends their team
// before that: written for them with the chosen day in it, theirs to
// change and copy. The leads get their link that morning; everyone else
// once their lead talked. There is no doing it later from here: until the
// team is told the setup isn't finished, and every page leads back to this
// step. Without a staff list there is no day to plan yet: the message
// alone, and Grasp's staff plan the day with the admin. Once a link went
// out and its first day has passed, that day had its effect and core takes
// no plan before today: the step says so, and that a team held back with
// no day of its own gets one with Grasp's staff, and goes on without the
// plan. A plan left as it was is not saved again; one changed and not
// saved yet keeps the setup from skipping past it to its end (unsaved.ts).

const styles = stylex.create({
  note: {
    display: "grid",
    gap: space["2"],
    padding: "18px",
  },
});

/** What Stephen answers as the message is copied. */
const copied = msg`Copied. Send it from your own email.`;

/**
 * Who gets their link first, and when, as the last screen says it: the
 * leads of the `going` teams on the day, everyone else once their lead
 * has talked; with no lead marked in them, everyone taking part on the day.
 */
const useFirstWords = ({
  leads,
  going,
  held,
  when,
}: {
  leads: number;
  going: number;
  held: number;
  when: string;
}): string => {
  const { t } = useLingui();
  if (leads === 0) {
    return held === 0
      ? t`Everyone taking part gets their link ${when}.`
      : t`${plural(going, {
          one: `Everyone taking part in # team gets their link ${when}.`,
          other: `Everyone taking part in # teams gets their link ${when}.`,
        })}`;
  }
  return held === 0
    ? t`Leads get their link ${when}. Everyone else right after their lead has talked to me.`
    : t`${plural(going, {
        one: `The lead of # team gets their link ${when}. Everyone else right after their lead has talked to me.`,
        other: `The leads of # teams get their link ${when}. Everyone else right after their lead has talked to me.`,
      })}`;
};

/**
 * What the step says, and Stephen as it arrives: the day to pick; no day
 * without a staff list; or, once the first day `fixed`, that it stands,
 * with the teams held back with no day of their own (`unplanned`) named.
 */
const useTeamWords = ({
  planned,
  fixed,
  unplanned,
}: {
  planned: boolean;
  fixed: boolean;
  unplanned: readonly string[];
}): { body: string | null; spoken: string } => {
  const { t } = useLingui();
  if (fixed) {
    // As the last screen says it (ready-step.tsx).
    const count = unplanned.length;
    const names = formatList(unplanned);
    const rest =
      count === 0
        ? ""
        : ` ${plural(count, {
            one: `${names} follows later, on a day you plan with Grasp’s team.`,
            other: `${names} follow later, on a day you plan with Grasp’s team.`,
          })}`;
    return {
      body: `${t`The interview links have gone out, so their day can’t be changed anymore. You can still copy your message to the team.`}${rest}`,
      spoken: `${t`The interview links have already gone out, so the day stays as it is. Your message to the team is still here if you need it.`}${rest}`,
    };
  }
  if (planned) {
    return {
      body: null,
      spoken: t`We’re nearly there. Before I reach out to anyone, it helps if they hear about me from you first. People open up a lot more when they know why I’m asking. So send them this message yourself, and then pick the day I can start.`,
    };
  }
  return {
    body: t`Send your team this message first. Grasp’s staff pick the interview day with you.`,
    spoken: t`We’re nearly there. Before I reach out to anyone, it helps if they hear about me from you first. People open up a lot more when they know why I’m asking. So send them this message yourself, and Grasp’s team will plan the day I start together with you.`,
  };
};

/**
 * What happens next under the plan as `choice` makes it, for the `teams`
 * that take part: who gets their link when, and the teams held back.
 */
const useNextWords = (
  choice: SendChoice,
  teams: readonly { id: string; name: string }[],
  roster: OnboardingView["roster"],
  today: string
): string => {
  const { t } = useLingui();
  const words = useDayWords(today);
  const whenOf = (day: string, time: string): string => {
    const date = words(day);
    return t`on ${date} at ${time}`;
  };
  const when = whenOf(choice.day, choice.time);
  const heldWhen =
    choice.heldDay === null ? "" : whenOf(choice.heldDay, choice.heldTime);
  const going = teams.length - choice.held.length;
  // A team taken out waits, unplanned: one sentence after what happens next says which, or when, if a plan set before has a day for it.
  const heldNames = formatList(
    teams
      .filter((team) => choice.held.includes(team.id))
      .map((team) => team.name)
  );
  const heldCount = choice.held.length;
  const later =
    choice.heldDay === null
      ? plural(heldCount, {
          one: `${heldNames} gets no link yet.`,
          other: `${heldNames} get no link yet.`,
        })
      : plural(heldCount, {
          one: `${heldNames} gets theirs ${heldWhen}.`,
          other: `${heldNames} get theirs ${heldWhen}.`,
        });
  const { leadCount } = roundsOf(roster, {
    later: Object.fromEntries(choice.held.map((id) => [id, null])),
  });
  const first = useFirstWords({
    leads: leadCount,
    going,
    held: heldCount,
    when,
  });
  return heldCount === 0 ? first : `${first} ${later}`;
};

/** The teams of `teams` the saved plan holds back with no day of their own, by name. */
const unplannedOf = (
  plan: OnboardingView["plan"],
  teams: readonly { id: string; name: string }[]
): string[] =>
  teams
    .filter((team) => plan?.later !== undefined && plan.later[team.id] === null)
    .map((team) => team.name);

/**
 * The message the admin sends the team before the first links go: short,
 * with the day in it as it is picked (`day`; none while Grasp's staff
 * still plan it), and their own name under it.
 */
const useWritten = (
  day: string | null,
  leadsFirst: boolean,
  admin: string
): string => {
  const { t } = useLingui();
  let opens = t`Hi everyone, soon you’ll get a personal link for a conversation with Stephen, Grasp’s AI interviewer.`;
  if (day !== null) {
    opens = leadsFirst
      ? t`Hi everyone, on ${day} the first of you will get a personal link for a conversation with Stephen, Grasp’s AI interviewer.`
      : t`Hi everyone, on ${day} you’ll get a personal link for a conversation with Stephen, Grasp’s AI interviewer.`;
  }
  const rest = t`He’d like to hear how your work really goes, and what you’d most like to make easier. It takes about 20 minutes, and you can talk or type.`;
  return [`${opens} ${rest}`, admin].filter((part) => part !== "").join("\n\n");
};

/** The message, on a sheet of its own: read, changed and copied. */
const TeamNote = ({
  message,
  onMessage,
  onCopied,
}: {
  message: string;
  onMessage: (message: string) => void;
  onCopied: () => void;
}) => {
  const { t } = useLingui();
  const title = useId();
  return (
    <div {...stylex.props(pane.sheet, styles.note)}>
      <span id={title}>
        <Text as="span" weight="medium">
          {t`Tell your team first`}
        </Text>
      </span>
      <Textarea
        aria-labelledby={title}
        onValueChange={onMessage}
        rows={4}
        value={message}
      />
      <span {...stylex.props(pane.start)}>
        <CopyButton onCopy={onCopied} value={message} variant="outline">
          {t`Copy message`}
        </CopyButton>
      </span>
    </div>
  );
};

export const TeamStep = ({
  data,
  today,
  message: kept,
  onMessage,
  onward,
}: StepProps) => {
  const { t } = useLingui();
  const { admin, view } = data;
  const { run, busy, failure } = useCoreAction();
  const refresh = useRefresh();
  // The teams that take part.
  const teams = (view.roster?.teams ?? [])
    .filter((team) => !team.off)
    .map(({ id, name }) => ({ id, name }));
  const teamIds = teams.map((team) => team.id);
  // What they set before stands; else the next working day at nine, every team. Changed and not
  // sent yet, it is as they left it: either for the teams that take part now.
  const from = JSON.stringify(view.plan);
  const [choice, setChoice] = useState(() => {
    const drafted = planDraft.of(from);
    return drafted === undefined
      ? choiceShown(view.plan, today, teamIds)
      : heldAmong(drafted, teamIds);
  });
  // A day picked shows as picked: he says nothing of it (Ruben: no fluff).
  const answer = useAnswer([copied]);
  const choose = (next: SendChoice) => {
    planDraft.keep(from, next);
    setChoice(next);
  };
  // Sent, it stays busy until every step reads what core now has, so it can't be pressed twice.
  const [refreshing, setRefreshing] = useState(false);
  const next = useNextWords(choice, teams, view.roster, today);
  const holds = choiceHolds(choice, teamIds);
  const send = async () => {
    if (!holds || busy || refreshing) {
      return;
    }
    // As it was saved: nothing to save again.
    if (unchangedFrom(choice, view.plan, teamIds)) {
      await onward();
      return;
    }
    const saved = await run(
      async (session) =>
        await session.onboarding.savePlan(
          replanOf(choice, view.plan, planDays.usual)
        )
    );
    if (saved !== undefined) {
      await refreshWhileBusy(refresh, setRefreshing);
      void onward();
    }
  };
  // No staff list yet: core plans no day without one. The message still goes; Grasp's staff plan
  // the day with the admin once the teams are set up.
  const planned = view.roster !== null;
  // A link went out and its day has passed: it had its effect, and stays as it is.
  const fixed = firstDayFixed(data, today);
  const asked = planned && !fixed;
  const { body, spoken } = useTeamWords({
    planned,
    fixed,
    unplanned: unplannedOf(view.plan, teams),
  });
  const words = useDayWords(today);
  const { leadCount } = roundsOf(view.roster, view.plan);
  const written = useWritten(
    planned ? words(choice.day) : null,
    leadCount > 0,
    admin
  );
  return (
    <CardStep
      body={body}
      end={
        <Button
          disabled={asked && !holds}
          onClick={() => {
            if (asked) {
              void send();
            } else {
              void onward();
            }
          }}
          size="lg"
          status={busy || refreshing ? "loading" : "idle"}
        >
          {t`Continue`}
        </Button>
      }
      spoken={spoken}
      title={t`When shall I start?`}
    >
      {asked ? (
        <SendPlanForm
          choice={choice}
          onChange={choose}
          summary={next}
          teams={teams}
          today={today}
        />
      ) : null}
      {/* Planned links wait for Grasp's agreements: said here, not only once one won't go. */}
      {fixed || view.agreed ? null : (
        <Text color="muted" size="sm">
          {t`Grasp is still putting the agreements in place. The links go out at the time you pick, or as soon as that is done if it’s later.`}
        </Text>
      )}
      <TeamNote
        message={kept ?? written}
        onCopied={() => {
          answer(copied);
        }}
        onMessage={onMessage}
      />
      <TopError>{failure}</TopError>
    </CardStep>
  );
};
