import { Card } from "@grasp-os/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { RefObject } from "react";

import { formatList } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { arrival } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import { listStyles } from "./home-list-styles.ts";
import { homeStyles } from "./home-styles.ts";

// Home's greeting ("Good morning Sanne") and, under it, two lines in
// Grasp's voice: what it read for the person (their brief's own line, else
// the apps it checks), and how many things are ready for their review,
// with "Look again" in the same sentence, which asks for the brief anew.
// Where the cards stand when nothing waits, a quiet card says the day is
// clear (`HomeEmpty`), so the page keeps its shape.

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

/** What Grasp read and where things stand, in its voice, as two sentences. */
const useStatus = ({
  summary,
  checked,
  open,
}: {
  summary: string | null;
  checked: readonly string[];
  open: number;
}): [string, string] => {
  const { t } = useLingui();
  const apps = formatList(checked.slice(0, 3));
  let read = summary ?? t`I checked ${apps}.`;
  if (summary === null && checked.length === 0) {
    read = t`Connect your apps, and I'll check them for you.`;
  }
  if (open === 0) {
    return [read, t`Everything is done for today.`];
  }
  // One to ten in words, as Grasp says them; more in figures.
  return [
    read,
    plural(open, {
      one: "One thing is ready for your review.",
      2: "Two things are ready for your review.",
      3: "Three things are ready for your review.",
      4: "Four things are ready for your review.",
      5: "Five things are ready for your review.",
      6: "Six things are ready for your review.",
      7: "Seven things are ready for your review.",
      8: "Eight things are ready for your review.",
      9: "Nine things are ready for your review.",
      10: "Ten things are ready for your review.",
      other: "# things are ready for your review.",
    }),
  ];
};

/**
 * Home's title, the greeting (Damsko's serif at 32px), and under it what
 * Grasp read and how many things wait now, `open` (the sidebar's Home row
 * counts the same), with Look again. `arriving` lets each rise into place
 * on the visit's first showing.
 */
export const HomeIntro = ({
  name,
  summary,
  checked,
  open,
  arriving,
  looking,
  onLookAgain,
  note,
}: {
  name: string | undefined;
  /** The brief's own line on the day, once written. */
  summary: string | null;
  /** The names of the apps the brief reads. */
  checked: readonly string[];
  open: number;
  arriving: boolean;
  /** While Grasp looks again. */
  looking: boolean;
  onLookAgain: () => void;
  /** Why it can't look again now. */
  note: string | undefined;
}) => {
  const { t } = useLingui();
  const { first, words } = useGreeting(name);
  const [read, waiting] = useStatus({ summary, checked, open });
  return (
    <div {...stylex.props(homeStyles.intro)}>
      <div {...stylex.props(arriving && arrival.rise(0))}>
        <Heading level={1} size="lg">
          {words} <span {...stylex.props(homeStyles.name)}>{first}</span>
        </Heading>
      </div>
      <p {...stylex.props(homeStyles.said)}>
        <span {...stylex.props(arriving && arrival.rise(1))}>
          <Text as="span" color="muted" size="lg">
            {read}
          </Text>
        </span>
        <span {...stylex.props(arriving && arrival.rise(1.6))}>
          <Text as="span" color="muted" size="lg">
            {waiting}{" "}
            <Link asChild>
              <button
                aria-disabled={looking}
                onClick={onLookAgain}
                type="button"
                {...stylex.props(listStyles.again)}
              >
                {looking
                  ? t`Checking…`
                  : t({
                      message: "Look again",
                      context: "Grasp checks the connected apps again",
                    })}
              </button>
            </Link>
          </Text>
        </span>
      </p>
      {note === undefined ? null : (
        <output>
          <Text as="span" color="muted" size="sm">
            {note}
          </Text>
        </output>
      )}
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
