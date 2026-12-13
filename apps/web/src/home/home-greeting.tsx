import { Card } from "@grasp-os/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { RefObject } from "react";

import { useMinute } from "../use-minute.ts";
import { arrival } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import { homeStyles } from "./home-styles.ts";

// Home's greeting ("Good morning, Sanne") and, under it, in Grasp's voice,
// how many things wait on the person now; where the cards stand when none
// does, a quiet card that says the day is clear (`HomeEmpty`), so the page
// keeps its shape.

/** The part of the day it is, at `hour`, for the greeting. */
const partOfDay = (hour: number): "morning" | "afternoon" | "evening" => {
  if (hour < 12) {
    return "morning";
  }
  return hour < 18 ? "afternoon" : "evening";
};

/** The greeting, by the part of the day, and the person's first name. */
const useGreeting = (name: string | undefined) => {
  const { t } = useLingui();
  // Read as Home mounts and each minute, never while it renders.
  const part = partOfDay(useMinute().getHours());
  return {
    first: name?.trim().split(/\s+/u)[0] ?? "",
    words: {
      morning: t({
        message: "Good morning",
        context: "the day's greeting, before the name",
      }),
      afternoon: t({
        message: "Good afternoon",
        context: "the day's greeting, before the name",
      }),
      evening: t({
        message: "Good evening",
        context: "the day's greeting, before the name",
      }),
    }[part],
  };
};

/** What waits now, in Grasp's voice, as two sentences. */
const useSummary = (open: number): [string, string] => {
  const { t } = useLingui();
  if (open === 0) {
    return [
      t`There are no open tasks at the moment.`,
      t`Come back later, or I'll let you know as soon as something needs you.`,
    ];
  }
  return [
    plural(open, {
      one: "One thing is waiting for you.",
      other: "# things are waiting for you.",
    }),
    t`The most urgent comes first.`,
  ];
};

/**
 * Home's title, the greeting (Damsko's serif at 32px), and how many
 * things wait on the person now, `open`: the sidebar's Home row counts the
 * same. `arriving` lets them rise into place on the visit's first showing.
 */
export const HomeGreeting = ({
  name,
  open,
  arriving,
  complete,
}: {
  name: string | undefined;
  open: number;
  arriving: boolean;
  complete: boolean;
}) => {
  const { first, words } = useGreeting(name);
  const [now, next] = useSummary(open);
  return (
    <div {...stylex.props(homeStyles.intro)}>
      <div {...stylex.props(arriving && arrival.rise(0))}>
        <Heading level={1} size="lg">
          {words} <span {...stylex.props(homeStyles.name)}>{first}</span>
        </Heading>
      </div>
      {complete ? (
        <p {...stylex.props(homeStyles.said, arriving && arrival.rise(1))}>
          <Text as="span" color="muted" size="lg">
            {now}
          </Text>
          <Text as="span" color="muted" size="lg">
            {next}
          </Text>
        </p>
      ) : null}
    </div>
  );
};

/**
 * Where the cards stand when nothing waits now: a quiet card that says
 * the day is clear and that new tasks show up here. `title` holds its
 * title, where focus lands once the last card is settled.
 */
export const HomeEmpty = ({
  title,
}: {
  title?: RefObject<HTMLDivElement | null>;
}) => {
  const { t } = useLingui();
  return (
    <Card padding="lg">
      <Empty size="sm">
        <EmptyHeader>
          {/* Home's own done mark, not the outlined check: the clear day
              reads as the cards' done. */}
          <EmptyMedia>
            <CompletionCheckmark scale="md" />
          </EmptyMedia>
          <div ref={title} tabIndex={-1} {...stylex.props(focusRingText)}>
            <EmptyTitle level={2}>{t`You're all clear for today`}</EmptyTitle>
          </div>
          <EmptyDescription>{t`New tasks will show up here.`}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </Card>
  );
};
