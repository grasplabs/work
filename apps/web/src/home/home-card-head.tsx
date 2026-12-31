import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useMinute } from "../hooks/use-minute.ts";
import { cardStyles } from "./home-card-styles.ts";
import type { HomeItem } from "./home-items.ts";
import { ItemBadge } from "./home-source-badge.tsx";
import { mailTime } from "./mail/mail-words.ts";
import { layout } from "./tray-styles.ts";

// The head of a card that is no mail, drawn as a mail's is (`WhoLine`): its
// source's logo, what to do, and under it whose it is, with when it came in
// at its end.

/** Whose a card is: the provider, with the account where the title doesn't name it; Grasp for what Grasp itself asks. */
const useWhose = ({ source, title, subject, context }: HomeItem): string => {
  const { t } = useLingui();
  if (subject.kind === "teammateDraft" && subject.draft.outside) {
    return t`${context} · Outside the company`;
  }
  if (
    subject.kind === "teammateDraft" ||
    subject.kind === "teammateHandover" ||
    subject.kind === "routine" ||
    subject.kind === "teammateChat"
  ) {
    return context;
  }
  const provider = source?.name ?? "Grasp";
  const account = source?.account ?? undefined;
  return account === undefined || title.includes(account)
    ? provider
    : t`${provider} (${account})`;
};

/** What to do, whose it is and when it came in. */
export const CardHead = ({ item }: { item: HomeItem }) => {
  const { t } = useLingui();
  const now = useMinute();
  const whose = useWhose(item);
  const { subject, title, urgent } = item;
  // A meeting's own time is the first thing its card says.
  const came = subject.kind === "brief" ? null : subject.at;
  return (
    <div {...stylex.props(cardStyles.head, layout.edge)}>
      <ItemBadge item={item} />
      <div {...stylex.props(layout.grow)}>
        <Heading level={2} size="2xs" tabIndex={-1}>
          <Text as="span" color="default" size="sm">
            <span {...stylex.props(cardStyles.title)}>
              {title}
              {urgent ? (
                <span
                  {...stylex.props(visuallyHidden)}
                >{` · ${t`Urgent`}`}</span>
              ) : null}
            </span>
          </Text>
        </Heading>
        <Text color="muted" size="sm">
          {whose}
        </Text>
      </div>
      {came === null ? null : (
        <Text as="span" color="muted" size="xs">
          {mailTime(came, now)}
        </Text>
      )}
    </div>
  );
};
