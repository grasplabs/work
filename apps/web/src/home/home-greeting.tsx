import type {
  BriefSyncIssue,
  WaitingBriefMeta,
} from "@grasp-os/shared/waiting";
import { Text } from "@grasp-os/ui/components/text";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatList } from "../format.ts";
import { arrival } from "./collapsible-section.tsx";
import { HomeHello } from "./home-hello.tsx";
import { homeStyles } from "./home-styles.ts";

// Home's greeting (home-hello.tsx) and, under it on one line, in Grasp's
// voice, how many things wait on the person now; a second line only when an
// app couldn't be read.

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

/** How many things wait, and what the count can't be trusted on. */
const useSummary = (
  open: number,
  complete: boolean,
  looking: boolean,
  issues: readonly BriefSyncIssue[] | undefined
): string[] => {
  const { t } = useLingui();
  const note = useSyncNote(issues);
  const notes = note === undefined ? [] : [note];
  if (!complete) {
    return [t`Some items may be missing.`, ...notes];
  }
  if (open === 0) {
    if (note !== undefined) {
      return notes;
    }
    return [looking ? t`Looking for new items.` : t`You're all caught up.`];
  }
  return [
    plural(open, {
      one: "One thing is waiting for you.",
      other: "# things are waiting for you.",
    }),
    ...notes,
  ];
};

/**
 * Home's title, the greeting, and how many things wait on the person now:
 * the sidebar's Home row counts the same. The count rises into place once,
 * as Home first shows (`arrival`); the greeting stood there already.
 */
export const HomeGreeting = ({
  name,
  open,
  complete,
  brief,
  looking,
}: {
  name: string | undefined;
  open: number;
  complete: boolean;
  brief?: WaitingBriefMeta | undefined;
  looking: boolean;
}) => {
  const lines = useSummary(open, complete, looking, brief?.syncIssues);
  return (
    <div {...stylex.props(homeStyles.intro)}>
      <HomeHello name={name} />
      <p {...stylex.props(homeStyles.said, arrival.rise)}>
        {lines.map((line) => (
          <Text as="span" color="muted" key={line} size="lg">
            {line}
          </Text>
        ))}
      </p>
    </div>
  );
};
