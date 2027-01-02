import { Button } from "@grasp-os/ui/components/button";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { formatList } from "../format.ts";
import { usePlatformAhead } from "../navigation.ts";
import { stopSpeaking } from "../voice/voice.ts";
import { dayAt, roundsOf } from "./plan.ts";
import { CardStep } from "./setup-card.tsx";
import type { SetupData, StepProps } from "./step-parts.ts";
import { WhenList } from "./when-list.tsx";
import type { Next } from "./when-list.tsx";

// The setup's last screen: that everything is ready, and what happens
// next, as the admin set it up, in a few lines: who gets their link first,
// who after them, and the report. From here into Grasp, or, where it opens
// only on Grasp's go, to wait for it.

/** What happens next, told back as the admin planned it. */
const useNext = (data: SetupData): Next[] => {
  const { t, i18n } = useLingui();
  const { plan, roster } = data.view;
  const report: Next = {
    when: t`About two weeks later`,
    what: t`We go through your report: what takes time and what can be easier`,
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

/** Runs `onward`, and then `over`, however it went. */
const until = async (
  onward: () => Promise<void>,
  over: () => void
): Promise<void> => {
  try {
    await onward();
  } finally {
    over();
  }
};

export const ReadyStep = ({
  data,
  onward,
}: Pick<StepProps, "data" | "onward">) => {
  const { t } = useLingui();
  const { admin, onGo } = data;
  const next = useNext(data);
  const [going, setGoing] = useState(false);
  usePlatformAhead();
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
    await until(onward, () => {
      setGoing(false);
    });
  };
  return (
    <CardStep
      end={
        <Button
          onClick={() => {
            void go();
          }}
          status={going ? "loading" : "idle"}
        >
          {onGo ? t`Finish` : t`Open Grasp`}
        </Button>
      }
      spoken={
        onGo
          ? t`That’s everything I need from you. Grasp opens for you and your team soon.`
          : t`That’s everything I need from you. You can start using Grasp now.`
      }
      wide
      title={admin === "" ? t`All set.` : t`All set, ${admin}.`}
    >
      <WhenList items={next} label={t`What happens next`} wide />
    </CardStep>
  );
};
