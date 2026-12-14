import type { HomeBriefEntry } from "@grasp-os/shared/home-preferences";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
} from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { ClockIcon, EyeOffIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import {
  formatDateTime,
  formatDuration,
  formatSince,
  formatTime,
} from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";

// The body of an item from the person's Home brief (meeting today or
// tomorrow, or a mail thread that waits for their reply), ported from the
// demo cards onto Damsko:
// - Meeting: clean time pill and attendees pill (with the full attendee
//   list on hover and focus), plus "Not answered" when the invitation is
//   still pending; space below for prep context in a later release without
//   drawing an empty box.
// - Mail: a quiet inset row for the thread (sender avatar, subject, sender
//   and time/message count) and a short plain excerpt, with no draft and
//   no Send button yet.
// Both carry "Don't show similar" in the card's foot alongside the card's
// own tools: one press adds a server-built rule to "Don't show me" and puts
// the card aside; disabled with a one-line tooltip once 20 rules are kept.
// When the card is narrow (< 24rem, e.g. on a phone or with the chat docked),
// "Don't show similar" collapses to a round icon button with its name as
// tooltip and accessible name so the foot stays on one row in every locale.

/** Keep the label where the card has room; flip to true to use the round icon everywhere. */
const muteIconOnly = false;

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // Quiet inset frame for a mail thread row, matching the demo's Inset.
  inset: { paddingInline: space["1"] },
  centred: { alignSelf: "center" },
  line: { flexBasis: 0, flexGrow: 1, minWidth: 0 },
  block: { display: "block" },
  // Attendees pill trigger: neutral tinted pill with avatar group leading.
  peopleButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    height: size.badgeHeight,
    margin: 0,
    paddingInlineStart: space["1"],
    paddingInlineEnd: space["3"],
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.muted,
      ":hover": { default: null, [media.hover]: colors.secondary },
    },
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
    cursor: "default",
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  peopleNames: {
    maxWidth: "16rem",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  peek: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: "13rem",
  },
  peekList: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  peekPerson: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  // Labelled pill while the card has room for the longest locale + 3 round tools.
  mutePill: {
    display: {
      default: "inline-flex",
      "@container (width < 24rem)": "none",
    },
  },
  // Round icon button once the card narrows (phone or docked chat), keeping one row.
  muteIcon: {
    display: {
      default: "none",
      "@container (width < 24rem)": "inline-flex",
    },
  },
});

/** Meeting time label: "Today, 11:00 – 11:30 · 30 min", "Tomorrow, 14:00 – 14:30 · 30 min", or date and time. */
const useMeetingSpan = (
  entry: Extract<HomeBriefEntry, { kind: "meeting" }>
): string | null => {
  const { t } = useLingui();
  const now = useMinute();
  if (entry.at === null) {
    return null;
  }
  const start = new Date(entry.at);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const startClock = formatTime(start);
  let when = formatDateTime(start);
  let time = startClock;
  if (entry.end !== null) {
    const end = new Date(entry.end);
    const ms = end.getTime() - start.getTime();
    const endClock = formatTime(end);
    time =
      ms > 0
        ? `${startClock} – ${endClock} · ${formatDuration(ms, "narrow")}`
        : `${startClock} – ${endClock}`;
    when = `${formatDateTime(start)} – ${endClock}`;
  }
  if (start.toDateString() === now.toDateString()) {
    return t({
      message: `Today, ${time}`,
      context: "a meeting's day and time",
    });
  }
  if (start.toDateString() === tomorrow.toDateString()) {
    return t({
      message: `Tomorrow, ${time}`,
      context: "a meeting's day and time",
    });
  }
  return when;
};

/** First two attendee first names ("Thomas, Sophie +1"); hovered or focused, the full attendee list. */
const AttendeesPill = ({ attendees }: { attendees: readonly string[] }) => {
  const { t } = useLingui();
  if (attendees.length === 0) {
    return null;
  }
  const first = attendees
    .slice(0, 2)
    .map((name) => name.split(/\s+/u)[0] ?? name);
  const rest = attendees.length - first.length;
  const names = first.join(", ");
  const summary = rest > 0 ? t`${names} +${rest}` : names;
  const count = attendees.length;
  return (
    <HoverCard openDelay={150}>
      <HoverCardTrigger asChild variant="default">
        <button
          aria-label={t`Attendees: ${summary}`}
          type="button"
          {...stylex.props(styles.peopleButton, focusRing)}
        >
          <AvatarGroup
            items={attendees.map((name) => ({ name }))}
            max={3}
            size="2xs"
          />
          <span {...stylex.props(styles.peopleNames)}>{summary}</span>
        </button>
      </HoverCardTrigger>
      <HoverCardContent width="content">
        <div {...stylex.props(styles.peek)}>
          <Text as="span" color="muted" size="xs">
            {plural(count, { one: "# person", other: "# people" })}
          </Text>
          <ul aria-label={t`Who comes`} {...stylex.props(styles.peekList)}>
            {attendees.map((name) => (
              <li key={name} {...stylex.props(styles.peekPerson)}>
                <Avatar decorative name={name} size="xs">
                  <AvatarFallback />
                </Avatar>
                <Text as="span" size="sm" style={styles.block} truncate>
                  {name}
                </Text>
              </li>
            ))}
          </ul>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
};

/** Meeting card content: time pill, attendees pill, and pending status if unanswered. */
const MeetingDetails = ({
  entry,
}: {
  entry: Extract<HomeBriefEntry, { kind: "meeting" }>;
}) => {
  const { t } = useLingui();
  const span = useMeetingSpan(entry);
  return (
    <div {...stylex.props(styles.row)}>
      {span === null ? null : (
        <Badge icon={ClockIcon} variant="default">
          {span}
        </Badge>
      )}
      <AttendeesPill attendees={entry.attendees} />
      {entry.pending ? (
        <Badge dot size="sm" variant="default">
          {t({ message: "Not answered", context: "an invitation's answer" })}
        </Badge>
      ) : null}
    </div>
  );
};

/** Mail card content: quiet thread row (sender, subject, time, message count) and clean excerpt. */
const MailDetails = ({
  entry,
  fallbackTitle,
}: {
  entry: Extract<HomeBriefEntry, { kind: "reply" }>;
  fallbackTitle: string;
}) => {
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
  return (
    <>
      {hasRow ? (
        <Card padding="none" size="sm" variant="outline">
          <div {...stylex.props(styles.inset)}>
            <Item size="sm">
              {entry.from === null ? null : (
                <ItemMedia style={styles.centred}>
                  <Avatar decorative name={entry.from} size="sm">
                    <AvatarFallback />
                  </Avatar>
                </ItemMedia>
              )}
              <ItemContent style={styles.line}>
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
            </Item>
          </div>
        </Card>
      ) : null}
      {entry.snippet === null ? null : (
        <Text color="muted" size="sm">
          {entry.snippet}
        </Text>
      )}
    </>
  );
};

/**
 * The body of a Home brief card (meeting or mail reply), with "Don't show
 * similar" and the card's own tools in its foot.
 */
export const HomeBriefBody = ({
  act,
  item,
  entry,
  muteFull,
  onMute,
}: {
  act: CardAct;
  item: HomeItem;
  entry: HomeBriefEntry;
  /** True when the person already keeps 20 "Don't show me" topics. */
  muteFull: boolean;
  /** Asks core to add a rule for this entry to "Don't show me" and set the card aside. */
  onMute: () => void;
}) => {
  const { t } = useLingui();
  const { title } = item;
  const muteLabel = t`Don't show similar`;
  const fullReason = muteFull
    ? t`Your Don't show me list is full. Remove one in Home preferences.`
    : undefined;
  const disabled = act.busy || muteFull;
  const iconButton = (
    <Why why={fullReason ?? muteLabel}>
      <Button
        aria-label={muteLabel}
        disabled={disabled}
        focusableWhenDisabled
        onClick={onMute}
        size="icon"
        tooltip={false}
        variant="outline"
      >
        <Icon icon={EyeOffIcon} />
      </Button>
    </Why>
  );
  return (
    <div {...stylex.props(cardStyles.parts)}>
      {entry.kind === "meeting" ? (
        <MeetingDetails entry={entry} />
      ) : (
        <MailDetails entry={entry} fallbackTitle={title} />
      )}
      <div {...stylex.props(cardStyles.foot)}>
        {muteIconOnly ? (
          iconButton
        ) : (
          <>
            <span {...stylex.props(styles.mutePill)}>
              <Why why={fullReason}>
                <Button
                  disabled={disabled}
                  focusableWhenDisabled
                  onClick={onMute}
                  tooltip={false}
                  variant="outline"
                >
                  <Icon icon={EyeOffIcon} />
                  {muteLabel}
                </Button>
              </Why>
            </span>
            <span {...stylex.props(styles.muteIcon)}>{iconButton}</span>
          </>
        )}
        {act.tools}
        {act.problem === undefined ? null : (
          <p
            role="alert"
            {...stylex.props(cardStyles.note, cardStyles.problem)}
          >
            {act.problem}
          </p>
        )}
      </div>
    </div>
  );
};
