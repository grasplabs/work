import type {
  BriefSyncIssue,
  WaitingBriefMeta,
  WaitingItem,
} from "@grasp-os/shared/waiting";
import { Heading } from "@grasp-os/ui/components/heading";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatList } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { arrival } from "./collapsible-section.tsx";
import { greetingCounts } from "./home-items.ts";
import { listStyles } from "./home-list-styles.ts";
import { homeStyles } from "./home-styles.ts";

// Home's greeting ("Good morning, Sanne") and, under it, in Grasp's voice,
// how many things wait on the person now, with "Look again" (shimmering
// while it checks).

/** The part of the day it is, at `hour`, for the greeting. */
const partOfDay = (hour: number): "morning" | "afternoon" | "evening" => {
  if (hour < 12) {
    return "morning";
  }
  return hour < 18 ? "afternoon" : "evening";
};

/** The greeting, by the part of the day, and the person's first name. */
const useGreeting = (name: string | undefined, now: Date) => {
  const { t } = useLingui();
  // Read as Home mounts and each minute, never while it renders.
  const part = partOfDay(now.getHours());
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

/** What the open cards actually ask. A mail decision isn't a reply, and
 * the calendar can still list meetings that have already started. */
const useSummary = (
  items: readonly WaitingItem[],
  now: Date,
  complete: boolean,
  looking: boolean,
  issues: readonly BriefSyncIssue[] | undefined
): [string, string] => {
  const { t } = useLingui();
  const syncNote = useSyncNote(issues);
  if (!complete) {
    return [t`Some items may be missing.`, syncNote ?? ""];
  }
  const { open, replies, meetings } = greetingCounts(items, now);
  if (open === 0) {
    if (syncNote !== undefined || looking) {
      return [syncNote ?? t`Looking for new items.`, ""];
    }
    return [t`You're all caught up.`, t`New tasks appear here.`];
  }
  const mail = plural(replies, {
    one: "One email needs a reply.",
    other: "# emails need a reply.",
  });
  const calendar = plural(meetings, {
    one: "You have one meeting coming up.",
    other: "You have # meetings coming up.",
  });
  if (replies === open || meetings === open) {
    return [replies > 0 ? mail : calendar, syncNote ?? ""];
  }
  const total = plural(open, {
    one: "One thing is waiting for you.",
    other: "# things are waiting for you.",
  });
  if (syncNote !== undefined) {
    return [total, syncNote];
  }
  if (meetings > 0 && replies > 0) {
    return [
      total,
      plural(meetings, {
        one: "You have mail to answer and a meeting ahead.",
        other: "You have mail to answer and meetings ahead.",
      }),
    ];
  }
  if (meetings > 0 || replies > 0) {
    return [total, replies > 0 ? mail : calendar];
  }
  return [total, t`The most urgent comes first.`];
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
  open: readonly WaitingItem[];
  complete: boolean;
  brief?: WaitingBriefMeta | undefined;
  looking?: boolean;
  onLookAgain?: () => void;
}) => {
  const { t } = useLingui();
  const time = useMinute();
  const { first, words } = useGreeting(name, time);
  const [now, next] = useSummary(
    open,
    time,
    complete,
    looking,
    brief?.syncIssues
  );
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
      <p {...stylex.props(homeStyles.said, arrival.rise)}>
        <Text as="span" color="muted" size="lg">
          {now}
        </Text>
        <Text as="span" color="muted" size="lg">
          {next}
          {canLookAgain ? (
            <>
              {next === "" ? null : " "}
              <Why why={noAiReason}>
                <button
                  aria-busy={looking || undefined}
                  aria-disabled={looking || !brief.canMake || undefined}
                  aria-label={looking ? t`Checking…` : undefined}
                  onClick={() => {
                    if (!looking && brief.canMake) {
                      onLookAgain();
                    }
                  }}
                  type="button"
                  {...stylex.props(
                    listStyles.again,
                    focusRingText,
                    looking ? listStyles.againChecking : listStyles.againLink,
                    !brief.canMake && listStyles.againOff
                  )}
                >
                  {looking ? (
                    <span {...stylex.props(listStyles.checkingShimmer)}>
                      <Shimmer>{t`Checking…`}</Shimmer>
                    </span>
                  ) : (
                    t({
                      message: "Look again",
                      context: "Grasp checks the connected apps again",
                    })
                  )}
                </button>
              </Why>
            </>
          ) : null}
        </Text>
      </p>
    </div>
  );
};
