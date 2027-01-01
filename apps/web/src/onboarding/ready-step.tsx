import { Button } from "@grasp-os/ui/components/button";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { formatList } from "../format.ts";
import { face } from "../interview/face.stylex.ts";
import { fits } from "../interview/talk.stylex.ts";
import { stopSpeaking } from "../voice/voice.ts";
import { dayAt, roundsOf } from "./plan.ts";
import { CardStep } from "./setup-card.tsx";
import type { SetupData, StepProps } from "./step-parts.ts";

// The setup's last screen: that everything is ready, and what happens
// next, as the admin set it up, in a few lines: who gets their link first,
// who after them, and the report. From here into Grasp, or, where it opens
// only on Grasp's go, to wait for it.

const styles = stylex.create({
  list: { display: "grid", margin: 0, padding: 0, listStyle: "none" },
  item: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 0.8fr) minmax(0, 1fr)",
      [fits.narrow]: "minmax(0, 1fr)",
    },
    columnGap: space["4"],
    paddingBlock: { default: "11px", [fits.narrow]: space["2"] },
    borderBlockStartWidth: { default: "1px", ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: "rgb(30 30 110 / 0.1)",
  },
  when: { fontWeight: 500, "::first-letter": { textTransform: "uppercase" } },
  what: { color: face.soft },
});

/** One thing that happens, and when. */
interface Next {
  when: string;
  what: string;
}

/** What happens next, told back as the admin planned it. */
const useNext = (data: SetupData): Next[] => {
  const { t, i18n } = useLingui();
  const { plan, roster } = data.view;
  const report: Next = {
    when: t`About two weeks later`,
    what: t`We go through the report together`,
  };
  if (plan === null) {
    return [
      { when: t`First`, what: t`Grasp’s team plans the day with you` },
      {
        when: t`On that day`,
        what: t`Your people get their link for a conversation with me`,
      },
      report,
    ];
  }
  const dayWords = { weekday: "long", day: "numeric", month: "long" } as const;
  // The plan's own day is a calendar day; a held team's moment is an instant, on the admin's clock.
  const day = new Intl.DateTimeFormat(i18n.locale, {
    ...dayWords,
    timeZone: "UTC",
  }).format(dayAt(plan.start));
  const local = new Intl.DateTimeFormat(i18n.locale, dayWords);
  const { leadCount, others, held } = roundsOf(roster, plan);
  const next: Next[] = [
    {
      when: day,
      what:
        leadCount === 0
          ? t`Everyone gets their link`
          : plural(leadCount, {
              one: "The team lead gets their link",
              other: "The team leads get their link",
            }),
    },
  ];
  if (leadCount > 0 && others > 0) {
    next.push({
      when: t`Right after`,
      what: t`Everyone else, once their lead has talked to me`,
    });
  }
  for (const { teams, at } of held) {
    const names = formatList(teams);
    next.push(
      at === null
        ? {
            when: t({ message: "Later", context: "the setup's last screen" }),
            what: t`${names}, on a day you plan with Grasp’s team`,
          }
        : { when: local.format(new Date(at)), what: names }
    );
  }
  return [...next, report];
};

export const ReadyStep = ({
  data,
  onward,
}: Pick<StepProps, "data" | "onward">) => {
  const { t } = useLingui();
  const { admin, onGo } = data;
  const next = useNext(data);
  const [going, setGoing] = useState(false);
  // Leaving the screen, his voice stops with it.
  useEffect(
    () => () => {
      stopSpeaking();
    },
    []
  );
  const go = async (): Promise<void> => {
    setGoing(true);
    stopSpeaking();
    // Still here after it, the finish didn't go through: that is said over the page, and the way on is back.
    await onward();
    setGoing(false);
  };
  return (
    <CardStep
      end={
        <Button
          onClick={() => {
            void go();
          }}
          size="lg"
          status={going ? "loading" : "idle"}
        >
          {onGo ? t`Finish` : t`Open Grasp`}
        </Button>
      }
      spoken={
        onGo
          ? t`That’s everything I need from you. Grasp opens for you and your team soon.`
          : t`That’s everything I need from you. From here on, Grasp is all yours.`
      }
      title={admin === "" ? t`All set.` : t`All set, ${admin}.`}
    >
      <ol aria-label={t`What happens next`} {...stylex.props(styles.list)}>
        {next.map(({ when, what }) => (
          <li key={`${when} ${what}`} {...stylex.props(styles.item)}>
            <span {...stylex.props(styles.when)}>{when}</span>
            <span {...stylex.props(styles.what)}>{what}</span>
          </li>
        ))}
      </ol>
    </CardStep>
  );
};
