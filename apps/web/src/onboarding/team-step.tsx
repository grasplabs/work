import { planDays } from "@grasp-os/shared/onboarding";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatList } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { CalmStep, useUnsavedChanges } from "./calm-frame.tsx";
import { MessageCompose } from "./message-compose.tsx";
import { roundsOf } from "./plan.ts";
import { SendPlanForm, useSendWords } from "./send-plan-form.tsx";
import {
  choiceHolds,
  choiceShown,
  replanOf,
  unchangedFrom,
} from "./send-plan.ts";
import type { SendChoice } from "./send-plan.ts";
import { refreshWhileBusy, useRefresh } from "./step-parts.ts";
import type { StepProps } from "./step-parts.ts";
import { useAnswer } from "./step-voice.tsx";
import { planDraft } from "./visit.ts";

// Tell the team, and plan the interviews: the message the admin sends
// themselves, as a new email Stephen writes for them the first time
// (message-compose.tsx), theirs to change and copy; then the day, and
// which teams, on one card of its own. The leads get their link that
// morning; everyone else once their lead talked. There is no doing it
// later from here: until the team is told the setup isn't finished, and
// every page leads back to this step. Without a staff list there is no day
// to plan yet: the letter alone, and Grasp's staff plan the day with the
// admin. Once a link went out and its first day has passed, that day had
// its effect and core takes no plan before today: the step says so, and
// that a team held back with no day of its own gets one with Grasp's
// staff, and goes on without the plan. A plan left as it was is not saved
// again; one changed and not saved yet keeps the setup from skipping past
// it to its end.

/** Wide enough for the message and the plan side by side. */
const wide = "@media (width >= 72rem)";

const styles = stylex.create({
  // The message and when the links go out: one under the other, and on a wide screen side by side,
  // out past the column on its middle, so the whole step fits a laptop's screen without scrolling.
  stack: {
    display: "grid",
    gap: { default: space[4], [wide]: space[6] },
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [wide]: "minmax(0, 1.1fr) minmax(0, 1fr)",
    },
    alignItems: "stretch",
    width: { default: "100%", [wide]: "min(68rem, calc(100vw - 4rem))" },
    // On its middle, past the column on both sides alike.
    marginInline: {
      default: 0,
      [wide]: "calc((100% - min(68rem, calc(100vw - 4rem))) / 2)",
    },
  },
  // The message alone, with no plan beside it: the column's own width, on its middle.
  alone: {
    gridTemplateColumns: "minmax(0, 1fr)",
    width: "100%",
    marginInline: 0,
  },
  // The plan and Grasp's note over it, one column: beside the message, never pushed under it.
  side: {
    display: "flex",
    flexDirection: "column",
    gap: space[4],
    minWidth: 0,
  },
  // Copy on the end edge of the message's foot, where the hand goes on.
  foot: { display: "flex", justifyContent: "flex-end" },
});

/** What Stephen answers as the message is copied. */
const copied = msg`Copied. Send it from your own email.`;

/**
 * Who gets their link first, and when, as "What happens next" says it:
 * the leads of the `going` teams on the day, everyone else once their lead
 * has talked; with no lead marked in them, everyone taking part on the day,
 * as the plan's story tells it (plan-story.tsx).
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
}): { body: string; spoken: string } => {
  const { t } = useLingui();
  if (fixed) {
    // As the plan's story says it (plan-story.tsx).
    const teams = unplanned;
    const names = formatList(teams);
    const rest =
      teams.length === 0
        ? ""
        : ` ${plural(teams.length, {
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
      body: t`Pick the day the interview links go out. Send your team this message first.`,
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
  const sendWords = useSendWords(today);
  const when = sendWords(choice.day, choice.time);
  const heldWhen =
    choice.heldDay === null ? "" : sendWords(choice.heldDay, choice.heldTime);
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

/**
 * Whether the plan's first day is fixed: a link went out, and that day has
 * passed, so core takes no plan from it (`onboarding.past`).
 */
const firstDayFixed = (
  { links, view }: Pick<StepProps["data"], "links" | "view">,
  today: string
): boolean =>
  view.plan !== null &&
  view.plan.start < today &&
  links.some((link) => link.path !== null);

/** The teams of `teams` the saved plan holds back with no day of their own, by name. */
const unplannedOf = (
  plan: OnboardingView["plan"],
  teams: readonly { id: string; name: string }[]
): string[] =>
  teams
    .filter((team) => plan?.later !== undefined && plan.later[team.id] === null)
    .map((team) => team.name);

export const TeamStep = ({
  data,
  today,
  message: kept,
  onMessage,
  onward,
}: StepProps) => {
  const { t } = useLingui();
  const { admin, company, view } = data;
  const { run, busy, failure } = useCoreAction();
  const refresh = useRefresh();
  const written = [
    t`Hi everyone,`,
    t`As you may have heard, we’re working with Grasp to map out where we as an organization can work smarter with AI. Above all, we want to see where too much time now goes into manual work, retyping and recurring chores, so we can automate those things and have more time left for the work that really matters.`,
    t`To do that well, we don’t want to guess from the sidelines what could be better. You know best how the work really goes, and where it chafes.`,
    t`That’s why this week you’ll get a personal link for a conversation with Stephen, Grasp’s AI interviewer. Stephen asks you a few focused questions about your daily work and the things you’d most like to make easier or faster. The conversation takes about 20 minutes, and you can talk or type. Please try to finish the interview within a week of getting the link.`,
    t`With everything you share, we’ll make a clear overview of where AI can really help us, so we can then make the best improvements together.`,
    t`Thanks in advance for thinking along!`,
    admin,
  ].join("\n\n");
  const message = kept ?? written;
  // The teams that take part, with how many of their people do.
  const teams = (view.roster?.teams ?? [])
    .filter((team) => !team.off)
    .map((team) => ({
      id: team.id,
      name: team.name,
      people: (view.roster?.people ?? []).filter(
        (person) => person.team === team.id && !person.away
      ).length,
    }));
  // What they set before stands; else the next working day at nine, every team. Changed and not sent yet, it is as they left it.
  const from = JSON.stringify(view.plan);
  const [choice, setChoice] = useState(
    () =>
      planDraft.of(from) ??
      choiceShown(
        view.plan,
        today,
        teams.map((team) => team.id)
      )
  );
  // A day picked shows as picked: he says nothing of it (Ruben: no fluff).
  const answer = useAnswer([copied]);
  const choose = (next: SendChoice) => {
    planDraft.keep(from, next);
    setChoice(next);
  };
  // A day field holding typed text that is no day to plan: the plan waits for one.
  const [wrong, setWrong] = useState({ first: false, later: false });
  // Sent, it stays busy until every step reads what core now has, so it can't be pressed twice.
  const [refreshing, setRefreshing] = useState(false);
  const teamIds = teams.map((team) => team.id);
  const next = useNextWords(choice, teams, view.roster, today);
  const holds = !wrong.first && !wrong.later && choiceHolds(choice, teamIds);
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
  // Changed and not saved: the setup doesn't skip past it to its end.
  useUnsavedChanges(asked && !unchangedFrom(choice, view.plan, teamIds));
  const { body, spoken } = useTeamWords({
    planned,
    fixed,
    unplanned: unplannedOf(view.plan, teams),
  });
  // The plan, or Grasp's note that the agreements aren't in yet, beside the message.
  const beside = asked || (!fixed && !view.agreed);
  return (
    <CalmStep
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
      title={t`Schedule the interviews`}
    >
      <div {...stylex.props(styles.stack, !beside && styles.alone)}>
        <MessageCompose
          changed={kept !== null}
          foot={
            <div {...stylex.props(styles.foot)}>
              <CopyButton
                onCopy={() => {
                  answer(copied);
                }}
                size="lg"
                value={message}
                variant="outline"
              >
                {t`Copy the message`}
              </CopyButton>
            </div>
          }
          onValueChange={onMessage}
          to={
            company === null
              ? t`Everyone on your team`
              : t`Everyone at ${company}`
          }
          value={message}
        />
        {/* The plan's column: Grasp's note over the plan, so the plan stays beside the message. */}
        {beside ? (
          <div {...stylex.props(styles.side)}>
            {/* Planned links wait for Grasp's agreements: said here, not only once one won't go. */}
            {view.agreed ? null : (
              <Text color="muted" size="sm">
                {t`Grasp is still putting the agreements in place. The links go out at the time you pick, or as soon as that is done if it’s later.`}
              </Text>
            )}
            {asked ? (
              <SendPlanForm
                choice={choice}
                onChange={choose}
                onWrong={(field, now) => {
                  setWrong((before) => ({ ...before, [field]: now }));
                }}
                summary={
                  <output aria-live="polite">
                    <Text as="span">{next}</Text>
                  </output>
                }
                teams={teams}
                today={today}
              />
            ) : null}
          </div>
        ) : null}
        <TopError>{failure}</TopError>
      </div>
    </CalmStep>
  );
};
