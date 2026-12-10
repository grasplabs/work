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
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, RefObject } from "react";

import { useMinute } from "../use-minute.ts";
import { DoneMark } from "./day/done-mark.tsx";

// Home's greeting ("Good morning, Sanne") and the room it stands in, the
// same whether the day is full (day/day-view.tsx) or nothing is open
// (`HomeEmpty`), so Home never moves its first words between the two.

/** The list's column at its widest: two thirds of the cards' reading width. */
const leftWidth = `calc(${size.containerDefault} * 2 / 3)`;

export const homeStyles = stylex.create({
  // The page's own frame: the pane's whole width, which the page queries
  // for its gutters and columns.
  frame: {
    containerType: "inline-size",
    width: "100%",
    paddingBlockStart: space["10"],
  },
  // One column, then two once the page has room for both: the list as wide
  // as its rows need, the cards at their reading width, both at most their
  // own width so a wide screen gives its extra room to both sides evenly,
  // never to the middle. The gutters grow with the room, from the pane's
  // own edge, and are never smaller than the gap between the columns.
  page: {
    boxSizing: "content-box",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@container (width >= 52rem)": "minmax(0, 2fr) minmax(0, 3fr)",
    },
    maxWidth: {
      default: size.containerDefault,
      "@container (width >= 52rem)": `calc(${leftWidth} + ${size.containerDefault} + ${space["10"]})`,
    },
    marginInline: "auto",
    paddingInline: {
      default: space["2"],
      "@container (width >= 52rem)": space["6"],
      "@container (width >= 68rem)": space["8"],
    },
    columnGap: space["10"],
    rowGap: space["12"],
    alignItems: "start",
  },
  left: {
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    position: { default: "static", "@container (width >= 52rem)": "sticky" },
    top: space["10"],
    minWidth: 0,
  },
  intro: { display: "flex", flexDirection: "column", gap: space["4"] },
  name: { color: colors.mutedForeground },
  // Each sentence breaks into even lines, so no short tail ("nodig
  // heeft.") hangs under a long first line; "pretty" only guards a single
  // word.
  said: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    textWrap: "balance",
  },
  // Nothing open: the page scrolls on its own under its bar, with room
  // for the chat's box over its foot.
  pane: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingBlockStart: space["7"],
    paddingBlockEnd: space["24"],
    paddingInline: space["6"],
  },
});

/** The part of the day it is, at `hour`, for the greeting. */
const partOfDay = (hour: number): "morning" | "afternoon" | "evening" => {
  if (hour < 12) {
    return "morning";
  }
  return hour < 18 ? "afternoon" : "evening";
};

/** The greeting, by the part of the day, and the person's first name. */
export const useGreeting = (name: string | undefined) => {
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

/** Home's title: the greeting, as the chat page's has it (Damsko's serif at 32px). */
export const Greeting = ({ name }: { name: string | undefined }) => {
  const { first, words } = useGreeting(name);
  return (
    <Heading level={1} size="lg">
      {words} <span {...stylex.props(homeStyles.name)}>{first}</span>
    </Heading>
  );
};

/**
 * Home with nothing open: the greeting where the day has it, and under it
 * that there is nothing to do now and that Grasp will say when there is;
 * the weekly report's row under that (`foot`), when the company has one.
 * Where the day's cards stand, a quiet card says the day is clear, so the
 * page keeps its shape.
 */
export const HomeEmpty = ({
  name,
  foot,
  title,
}: {
  name: string | undefined;
  foot?: ReactNode;
  title?: RefObject<HTMLDivElement | null>;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(homeStyles.pane)}>
      <div {...stylex.props(homeStyles.frame)}>
        <div {...stylex.props(homeStyles.page)}>
          <div {...stylex.props(homeStyles.left)}>
            <div {...stylex.props(homeStyles.intro)}>
              <Greeting name={name} />
              <p {...stylex.props(homeStyles.said)}>
                <Text as="span" color="muted" size="lg">
                  {t`There are no open tasks at the moment.`}
                </Text>
                <Text as="span" color="muted" size="lg">
                  {t`Come back later, or I'll let you know as soon as something needs you.`}
                </Text>
              </p>
            </div>
            {foot}
          </div>
          <Card padding="lg">
            <Empty size="sm">
              <EmptyHeader>
                {/* The day's own done mark (ink, the check knocked out), not
                    the outlined check: the clear day reads as the cards' done. */}
                <EmptyMedia>
                  <DoneMark scale="md" />
                </EmptyMedia>
                <div ref={title} tabIndex={-1} {...stylex.props(focusRingText)}>
                  <EmptyTitle
                    level={2}
                  >{t`You're all clear for today`}</EmptyTitle>
                </div>
                <EmptyDescription>
                  {t`New tasks will show up here.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </Card>
        </div>
      </div>
    </div>
  );
};
