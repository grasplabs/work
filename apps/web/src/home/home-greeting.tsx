import type {
  BriefSyncIssue,
  WaitingBriefMeta,
} from "@grasp-os/shared/waiting";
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
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatList } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { arrival } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import { listStyles } from "./home-list-styles.ts";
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

/** One calm sentence for stale or failing personal sync sources, or undefined when healthy. */
const useSyncNote = (
  issues: readonly BriefSyncIssue[] | undefined
): string | undefined => {
  const { t } = useLingui();
  if (issues === undefined || issues.length === 0) {
    return undefined;
  }
  const failing = issues.filter(({ status }) => status === "failing");
  if (failing.length > 0) {
    const names = formatList(failing.map(({ name }) => name));
    return t`${names} couldn't sync.`;
  }
  const names = formatList(issues.map(({ name }) => name));
  return issues.length === 1
    ? t`${names} hasn't synced recently.`
    : t`${names} haven't synced recently.`;
};

/** What waits now, in Grasp's voice, as two sentences. */
const useSummary = (
  open: number,
  issues: readonly BriefSyncIssue[] | undefined
): [string, string] => {
  const { t } = useLingui();
  const syncNote = useSyncNote(issues);
  if (open === 0) {
    return [
      t`There are no open tasks at the moment.`,
      syncNote ??
        t`Come back later, or I'll let you know as soon as something needs you.`,
    ];
  }
  return [
    plural(open, {
      one: "One thing is waiting for you.",
      other: "# things are waiting for you.",
    }),
    syncNote ?? t`The most urgent comes first.`,
  ];
};

/**
 * Home's title, the greeting (Damsko's serif at 32px), and how many
 * things wait on the person now, `open`: the sidebar's Home row counts the
 * same. They rise into place once, as Home first shows (`arrival`).
 */
export const HomeGreeting = ({
  name,
  open,
  complete,
  brief,
  looking = false,
  onLookAgain,
}: {
  name: string | undefined;
  open: number;
  complete: boolean;
  brief?: WaitingBriefMeta | undefined;
  looking?: boolean;
  onLookAgain?: () => void;
}) => {
  const { t } = useLingui();
  const { first, words } = useGreeting(name);
  const [now, next] = useSummary(open, brief?.syncIssues);
  const canLookAgain = brief !== undefined && onLookAgain !== undefined;
  const noAiReason =
    brief !== undefined && !brief.canMake
      ? t`Connect an AI provider in Settings first.`
      : undefined;
  return (
    <div {...stylex.props(homeStyles.intro)}>
      <div {...stylex.props(arrival.rise)}>
        <Heading level={1} size="lg">
          {words} <span {...stylex.props(homeStyles.name)}>{first}</span>
        </Heading>
      </div>
      {complete ? (
        <p {...stylex.props(homeStyles.said, arrival.rise)}>
          <Text as="span" color="muted" size="lg">
            {now}
          </Text>
          <Text as="span" color="muted" size="lg">
            {next}
            {canLookAgain ? (
              <>
                {" "}
                <Why why={noAiReason}>
                  <Link asChild>
                    <button
                      aria-disabled={looking || !brief.canMake || undefined}
                      onClick={() => {
                        if (!looking && brief.canMake) {
                          onLookAgain();
                        }
                      }}
                      type="button"
                      {...stylex.props(
                        listStyles.again,
                        !brief.canMake && listStyles.againOff
                      )}
                    >
                      {looking
                        ? t`Checking…`
                        : t({
                            message: "Look again",
                            context: "Grasp checks the connected apps again",
                          })}
                    </button>
                  </Link>
                </Why>
              </>
            ) : null}
          </Text>
        </p>
      ) : null}
    </div>
  );
};

/**
 * Where the cards stand when nothing waits now: a quiet card that says
 * the day is clear and that new tasks show up here.
 */
export const HomeEmpty = () => {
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
          <EmptyTitle level={2}>{t`You're all clear for today`}</EmptyTitle>
          <EmptyDescription>{t`New tasks will show up here.`}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </Card>
  );
};
