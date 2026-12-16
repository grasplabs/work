import type { ReplyBriefEntry } from "@grasp-os/shared/home-preferences";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  Icon,
  MailIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { formatDateTime, formatSince } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { CollapsibleSection } from "./collapsible-section.tsx";

// A single Damsko Item owns the entire hover surface and its corners.
const styles = stylex.create({
  message: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
    paddingInline: space["4"],
    paddingBlockStart: space["3"],
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
  },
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

/** Show the latest message here. Only the explicit provider link opens a tab. */
export const MailDetails = ({
  entry,
  fallbackTitle,
}: {
  entry: ReplyBriefEntry;
  fallbackTitle: string;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const [open, setOpen] = useState(false);
  const id = useId();
  const parts: string[] = [];
  if (entry.from !== null) {
    parts.push(entry.from);
  }
  parts.push(formatSince(entry.latestAt, now));
  const messageCount = entry.messages;
  if (messageCount > 1) {
    parts.push(plural(messageCount, { one: "# message", other: "# messages" }));
  }
  const heading = entry.subject ?? entry.from ?? fallbackTitle;
  const meta = parts.join(" · ");
  const google =
    entry.mailUrl !== null &&
    new URL(entry.mailUrl).hostname === "mail.google.com";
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
      <span aria-hidden="true" {...stylex.props(styles.mailOpenMark)}>
        <Icon icon={open ? ChevronUpIcon : ChevronDownIcon} />
      </span>
    </>
  );
  return (
    <>
      <div>
        <Item asChild showChevron={false} size="sm" variant="muted">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {rowContent}
          </button>
        </Item>
        <CollapsibleSection open={open}>
          <div id={id} {...stylex.props(styles.message)}>
            <Text size="xs" color="muted">
              {formatDateTime(entry.latestAt)}
            </Text>
            {entry.snippet === null ? null : (
              <Text size="sm">{entry.snippet}</Text>
            )}
            {entry.mailUrl === null ? null : (
              <Text size="xs">
                <Link external href={entry.mailUrl}>
                  {google ? t`Open in Gmail` : t`Open in Outlook`}
                </Link>
              </Text>
            )}
          </div>
        </CollapsibleSection>
      </div>
      {entry.summary === null || (open && entry.snippet !== null) ? null : (
        <Text color="muted" size="sm">
          {entry.summary}
        </Text>
      )}
    </>
  );
};
