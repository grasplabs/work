import { planDays } from "@grasp-os/shared/onboarding";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { dayOnClock } from "../day-on-clock.ts";
import { formatList } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { face } from "../interview/face.stylex.ts";
import { pane } from "./pane.ts";
import { roundsOf } from "./plan.ts";
import { SendPlanForm, useDayWords } from "./send-plan-form.tsx";
import {
  choiceAgain,
  choiceHolds,
  choiceShown,
  clockOf,
  heldAmong,
  replanOf,
  unchangedFrom,
} from "./send-plan.ts";
import type { SendChoice } from "./send-plan.ts";
import { CardStep } from "./setup-card.tsx";
import { planDraft } from "./setup-drafts.ts";
import { useInnerBack } from "./setup-frame.tsx";
import { refreshWhileBusy, useRefresh } from "./step-parts.ts";
import type { StepProps } from "./step-parts.ts";
import { useAnswer } from "./step-voice.tsx";
import { firstDayFixed, firstDayMissed } from "./unsaved.ts";
import { WhenList } from "./when-list.tsx";
import type { Next } from "./when-list.tsx";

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

/** Wide enough for the card to hold two columns. */
const roomy = "@container interview (width >= 1180px)";

const styles = stylex.create({
  // One column, or on a wide card two: the day and hour, and beside them what comes of it.
  plan: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [roomy]: "minmax(0, 1.1fr) minmax(0, 1fr)",
    },
    alignItems: "start",
    gap: { default: space["3"], [roomy]: space["6"] },
  },
  message: { display: "grid" },
  copy: { justifySelf: "end", marginBlockStart: "6px" },
  side: { display: "grid", gap: space["3"] },
  rounds: { paddingInline: space["4"], paddingBlock: space["1"] },
  chevron: { marginInlineStart: "auto", color: face.soft },
});

/** What Stephen answers as the message is copied. */
const copied = msg`Copied. Send it from your own email.`;

/** What the card holds: days to pick, or why there are none. */
type Shows =
  /**
   * `missed`: the day picked before passed, and nothing was sent on it.
   * `byHand`: some of its links don't go on another day either, and are
   * the admin's to send.
   */
  | { kind: "day"; missed: boolean; byHand: boolean }
  | { kind: "nobody" }
  /**
   * Fixed: the first day passed with links already issued, on which day and
   * hour, whether any reached someone (not all still `fresh`), and the teams
   * held back with no day of their own.
   */
  | {
      kind: "fixed";
      day: string;
      time: string;
      sent: boolean;
      unplanned: readonly string[];
    };

/** What the step says, and Stephen as it arrives: the day to pick, and what happens on it; or why no day can be picked. */
const useTeamWords = (shows: Shows): { body: string; spoken: string } => {
  const { t } = useLingui();
  if (shows.kind === "fixed") {
    const { day, time, sent, unplanned } = shows;
    const count = unplanned.length;
    const names = formatList(unplanned);
    const rest =
      count === 0
        ? ""
        : ` ${plural(count, {
            one: `${names} follows later, on a day you plan with Grasp’s team.`,
            other: `${names} follow later, on a day you plan with Grasp’s team.`,
          })}`;
    const first = sent
      ? t`The first invitations went out on ${day} at ${time}, so that day can’t be changed anymore.`
      : t`The first invitations were already prepared for ${day} at ${time}, so that day can’t be changed anymore. Send any outstanding links or fix failed email addresses on the Interviews page.`;
    const body = `${first}${rest}`;
    return { body, spoken: body };
  }
  if (shows.kind === "nobody") {
    return {
      body: t`There’s nobody to invite yet. Add your people first and you can pick the day here. Or plan it with Grasp’s team.`,
      spoken: t`I can’t send invitations yet, because I don’t know who works here. Add your people first and you can pick the day here. Or plan it with Grasp’s team.`,
    };
  }
  const gets = t`Everyone gets a personal link and talks to me when it suits them, in about 20 minutes.`;
  const tell = t`Tell your team before that day. I’ve written a message you can send them.`;
  if (shows.missed) {
    const passed = t`Your day has passed and nothing was sent. Pick a new one.`;
    const body = shows.byHand
      ? `${passed} ${t`A few links are yours to send, on the Interviews page.`}`
      : passed;
    return { body, spoken: `${body} ${tell}` };
  }
  return {
    body: gets,
    spoken: `${t`On which day shall I send the invitations?`} ${gets} ${tell}`,
  };
};

/**
 * Who gets their link when, under the plan as `choice` makes it over the
 * one `saved`: the leads on the day, everyone else once their lead has
 * talked (with no lead marked, everyone on the day), and the teams held
 * back, each at its own moment.
 */
const useRounds = (
  choice: SendChoice,
  saved: OnboardingView["plan"],
  roster: OnboardingView["roster"],
  today: string
): Next[] => {
  const { t } = useLingui();
  const words = useDayWords(today);
  const whenOf = (day: string, time: string): string => {
    const date = words(day);
    return t`${date} at ${time}`;
  };
  const { leadCount, others, held } = roundsOf(
    roster,
    replanOf(choice, saved, planDays.usual)
  );
  const when = whenOf(choice.day, choice.time);
  const next: Next[] = [];
  if (leadCount > 0) {
    next.push({
      when,
      what: plural(leadCount, {
        one: "# team lead gets their link",
        other: "# team leads get their link",
      }),
    });
    if (others > 0) {
      next.push({
        when: t`After that`,
        what: plural(others, {
          one: "# colleague, once their team lead has talked to me",
          other: "# colleagues, each once their team lead has talked to me",
        }),
      });
    }
  } else if (others > 0) {
    next.push({
      when,
      what: plural(others, {
        one: "# person gets their link",
        other: "# people get their link",
      }),
    });
  }
  // A team taken out waits, unplanned, unless a plan set before has a day for it.
  for (const { teams, at } of held) {
    const names = formatList(teams);
    next.push(
      at === null
        ? {
            when: t({ message: "Later", context: "the setup's last screen" }),
            what: t`${names}, on a day you plan with Grasp’s team`,
          }
        : { when: whenOf(dayOnClock(at), clockOf(at)), what: names }
    );
  }
  return next;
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
 * still plan it), whether only the first wave goes on that day (`inWaves`:
 * leads first or some teams held back), and their own name under it.
 */
const useWritten = (
  day: string | null,
  inWaves: boolean,
  admin: string
): string => {
  const { t } = useLingui();
  let opens = t`Hi everyone, soon you’ll get a personal link for a conversation with Stephen, Grasp’s AI interviewer.`;
  if (day !== null) {
    opens = inWaves
      ? t`Hi everyone, on ${day} the first of you will get a personal link for a conversation with Stephen, Grasp’s AI interviewer.`
      : t`Hi everyone, on ${day} you’ll get a personal link for a conversation with Stephen, Grasp’s AI interviewer.`;
  }
  const rest = t`He’d like to hear how your work really goes, and what you’d most like to make easier. It takes about 20 minutes, and you can talk or type.`;
  return [`${opens} ${rest}`, admin].filter((part) => part !== "").join("\n\n");
};

/**
 * Where the day stands in a message they changed: kept so, not in words, as
 * another day picked later comes into it by itself (a message said one day
 * and the links went on another).
 */
const dayMark = "\uE000";

/** The message as it is kept: the day, wherever it stands in it, marked; never a mark of their own, pasted say. */
const withMark = (message: string, day: string | null): string => {
  const theirs = message.replaceAll(dayMark, "");
  return day === null ? theirs : theirs.replaceAll(day, dayMark);
};

/** The message `kept`, with the day it is now in it; null where none is, or it asks for a day and there is none. */
const withDay = (kept: string | null, day: string | null): string | null =>
  kept === null || (day === null && kept.includes(dayMark))
    ? null
    : kept.replaceAll(dayMark, day ?? "");

/**
 * The message to the team over the day: theirs to change, with its copy on
 * the sheet it is on, and the way back to the day under it.
 */
const TeamMessage = ({
  message,
  onMessage,
  onDone,
}: {
  message: string;
  onMessage: (message: string) => void;
  onDone: () => void;
}) => {
  const { t } = useLingui();
  const answer = useAnswer([copied]);
  return (
    <CardStep
      body={t`People talk more openly when they hear about me from you first. Change it as you like and send it from your own email.`}
      end={<Button onClick={onDone}>{t`Done`}</Button>}
      silent
      title={t`Tell your team first`}
    >
      <div {...stylex.props(styles.message)}>
        <Textarea
          aria-label={t`Your message to the team`}
          onValueChange={onMessage}
          rows={8}
          value={message}
        />
        <CopyButton
          onCopy={() => {
            answer(copied);
          }}
          size="sm"
          style={styles.copy}
          value={message}
          variant="ghost"
        >
          {t`Copy message`}
        </CopyButton>
      </div>
    </CardStep>
  );
};

/**
 * The choice the step opens on: any unsaved draft while the day can still
 * change, else what core saved; where its day was missed, on the next
 * working day.
 */
const initialChoice = (
  data: StepProps["data"],
  today: string,
  teamIds: readonly string[]
): SendChoice => {
  const { plan } = data.view;
  const drafted = firstDayFixed(data, today)
    ? undefined
    : planDraft.of(JSON.stringify(plan));
  if (drafted !== undefined) {
    return heldAmong(drafted, teamIds);
  }
  return plan !== null && firstDayMissed(data, today)
    ? choiceAgain(plan, today, teamIds)
    : choiceShown(plan, today, teamIds);
};

/** What the card shows for the current plan and issued links. */
const showsOf = (
  data: StepProps["data"],
  choice: SendChoice,
  teams: readonly { id: string; name: string }[],
  words: (day: string) => string,
  today: string
): Shows => {
  if (firstDayFixed(data, today)) {
    return {
      kind: "fixed",
      day: words(choice.day),
      time: choice.time,
      sent: data.links.some((link) => link.path !== null && !link.fresh),
      unplanned: unplannedOf(data.view.plan, teams),
    };
  }
  return data.view.roster === null
    ? { kind: "nobody" }
    : {
        kind: "day",
        missed: firstDayMissed(data, today),
        byHand: data.links.some(
          (link) => link.path !== null && link.fresh && !link.resends
        ),
      };
};

/** The step's button, and beside it what else there is to do: teams to start with, or people to add. */
const TeamWays = ({
  busy,
  disabled,
  onContinue,
  onSomeTeams,
  onAddPeople,
}: {
  busy: boolean;
  disabled: boolean;
  onContinue: () => void;
  onSomeTeams: (() => void) | undefined;
  onAddPeople: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Button
        disabled={disabled}
        onClick={onContinue}
        status={busy ? "loading" : "idle"}
      >
        {t`Continue`}
      </Button>
      {onSomeTeams === undefined ? null : (
        <Button onClick={onSomeTeams} variant="ghost">
          {t`Start with some of the teams`}
        </Button>
      )}
      {onAddPeople === undefined ? null : (
        <Button onClick={onAddPeople} variant="ghost">
          {t`Add people`}
        </Button>
      )}
    </>
  );
};

/** What comes of the day they pick: who gets their link when (`rounds`, while it can still be picked), and the message that goes before. */
const Follows = ({
  rounds,
  agreed,
  onMessage,
}: {
  rounds: ReturnType<typeof useRounds> | null;
  /** Nothing holds the links back any more. */
  agreed: boolean;
  onMessage: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.side)}>
      {rounds === null ? null : (
        <output aria-live="polite" {...stylex.props(pane.sheet, styles.rounds)}>
          <WhenList items={rounds} label={t`Who gets their link when`} />
        </output>
      )}
      {/* Planned links wait for Grasp's agreements: said here, not only once one won't go. */}
      {agreed ? null : (
        <Text color="muted" size="sm">
          {t`Grasp is still putting the agreements in place. The links go out at the time you pick, or as soon as that is done if it’s later.`}
        </Text>
      )}
      <button
        onClick={onMessage}
        type="button"
        {...stylex.props(pane.tile, pane.lifts, focusRing)}
      >
        <span {...stylex.props(pane.words)}>
          <span>{t`Tell your team first`}</span>
          <span {...stylex.props(pane.small)}>
            {t`I’ve written a message you can send them`}
          </span>
        </span>
        <span {...stylex.props(styles.chevron)}>
          <Icon icon={ChevronRightIcon} />
        </span>
      </button>
    </div>
  );
};

export const TeamStep = ({
  data,
  today,
  message: kept,
  onMessage,
  go,
  path,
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
  // A link was already issued and its day has passed: it stays as it is.
  const fixed = firstDayFixed(data, today);
  const [choice, setChoice] = useState(() =>
    initialChoice(data, today, teamIds)
  );
  // All at once is the usual; taking a team out is a press away.
  const [byTeam, setByTeam] = useState(choice.held.length > 0);
  // The message to the team, opened over the day.
  const [writing, setWriting] = useState(false);
  // The step was said before the message opened: come back from it, it isn't said again.
  const [seen, setSeen] = useState(false);
  // A day picked shows as picked: he says nothing of it (Ruben: no fluff).
  const choose = (next: SendChoice) => {
    planDraft.keep(from, next);
    setChoice(next);
  };
  // Sent, it stays busy until every step reads what core now has, so it can't be pressed twice.
  const [refreshing, setRefreshing] = useState(false);
  const next = useRounds(choice, view.plan, view.roster, today);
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
  const asked = planned && !fixed;
  const words = useDayWords(today);
  const shows = showsOf(data, choice, teams, words, today);
  const { body, spoken } = useTeamWords(shows);
  const { leadCount, held } = roundsOf(view.roster, {
    later: Object.fromEntries(choice.held.map((id) => [id, null])),
  });
  const written = useWritten(
    planned ? words(choice.day) : null,
    leadCount > 0 || held.length > 0,
    admin
  );
  const day = planned ? words(choice.day) : null;
  const message = withDay(kept, day) ?? written;
  const closeMessage = () => {
    setWriting(false);
  };
  useInnerBack(writing ? closeMessage : null);
  if (writing) {
    return (
      <TeamMessage
        message={message}
        onDone={closeMessage}
        onMessage={(changed) => {
          onMessage(withMark(changed, day));
        }}
      />
    );
  }
  return (
    <CardStep
      body={body}
      end={
        <TeamWays
          busy={busy || refreshing}
          disabled={asked && !holds}
          onAddPeople={
            planned
              ? undefined
              : () => {
                  go(path.includes("leads") ? "leads" : "company");
                }
          }
          onContinue={() => {
            void (asked ? send() : onward());
          }}
          onSomeTeams={
            asked && teams.length > 1 && !byTeam
              ? () => {
                  setByTeam(true);
                }
              : undefined
          }
        />
      }
      key="day"
      silent={seen}
      spoken={spoken}
      title={t`When shall I send the invitations?`}
      wide={asked}
    >
      <div {...stylex.props(asked && styles.plan)}>
        {asked ? (
          <SendPlanForm
            byTeam={byTeam}
            choice={choice}
            onChange={choose}
            teams={teams}
            today={today}
          />
        ) : null}
        <Follows
          agreed={fixed || view.agreed}
          onMessage={() => {
            setSeen(true);
            setWriting(true);
          }}
          rounds={asked ? next : null}
        />
      </div>
      <TopError>{failure}</TopError>
    </CardStep>
  );
};
