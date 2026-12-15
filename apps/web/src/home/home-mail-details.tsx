import type { ReplyBriefEntry } from "@grasp-os/shared/home-preferences";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Card } from "@grasp-os/ui/components/card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowUpRightIcon, Icon, MailIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatSince } from "../format.ts";
import { useMinute } from "../use-minute.ts";

// The mail a card is about: a quiet inset row (sender, subject, time and
// message count) that opens it in Gmail or Outlook, and what it asks.

const styles = stylex.create({
  inset: { paddingInline: space["1"] },
  mailOpenMark: {
    display: "inline-flex",
    flexShrink: 0,
    alignSelf: "center",
    color: colors.mutedForeground,
  },
  centred: { alignSelf: "center" },
  lineFlex: { flexBasis: 0, flexGrow: 1, minWidth: 0 },
  block: { display: "block" },
});

/** Mail card content: clickable quoted mail row (opening in Gmail/Outlook) and plain summary. */
export const MailDetails = ({
  entry,
  fallbackTitle,
}: {
  entry: ReplyBriefEntry;
  fallbackTitle: string;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const parts: string[] = [];
  if (entry.from !== null) {
    parts.push(entry.from);
  }
  if (entry.at !== null) {
    parts.push(formatSince(entry.at, now));
  }
  const messageCount = entry.messages;
  if (messageCount > 1) {
    parts.push(plural(messageCount, { one: "# message", other: "# messages" }));
  }
  const heading = entry.subject ?? entry.from ?? fallbackTitle;
  const meta = parts.join(" · ");
  const hasRow = entry.from !== null || entry.subject !== null || meta !== "";
  const isAddressSender = entry.from !== null && entry.from.includes("@");
  const rowContent = (
    <>
      {entry.from === null ? null : (
        <ItemMedia style={styles.centred}>
          <Avatar decorative name={entry.from} size="sm">
            {isAddressSender ? (
              <AvatarFallback>
                <Icon icon={MailIcon} />
              </AvatarFallback>
            ) : (
              <AvatarFallback />
            )}
          </Avatar>
        </ItemMedia>
      )}
      <ItemContent style={styles.lineFlex}>
        <ItemTitle>
          <Text
            as="span"
            color="default"
            size="sm"
            style={styles.block}
            truncate
          >
            {heading}
          </Text>
        </ItemTitle>
        {meta === "" ? null : (
          <ItemDescription>
            <Text
              as="span"
              color="muted"
              size="xs"
              style={styles.block}
              truncate
            >
              {meta}
            </Text>
          </ItemDescription>
        )}
      </ItemContent>
      {entry.mailUrl === null ? null : (
        <>
          <span aria-hidden="true" {...stylex.props(styles.mailOpenMark)}>
            <Icon icon={ArrowUpRightIcon} />
          </span>
          <span {...stylex.props(visuallyHidden)}>{t`opens in a new tab`}</span>
        </>
      )}
    </>
  );
  return (
    <>
      {hasRow ? (
        <Card padding="none" size="sm" variant="outline">
          <div {...stylex.props(styles.inset)}>
            {entry.mailUrl === null ? (
              <Item size="sm">{rowContent}</Item>
            ) : (
              <Item asChild showChevron={false} size="sm">
                <a
                  href={entry.mailUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {rowContent}
                </a>
              </Item>
            )}
          </div>
        </Card>
      ) : null}
      {entry.summary === null ? null : (
        <Text color="muted" size="sm">
          {entry.summary}
        </Text>
      )}
    </>
  );
};
