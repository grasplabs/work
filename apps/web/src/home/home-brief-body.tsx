import type {
  BriefAttendee,
  BriefAttendeeResponse,
  HomeBriefEntry,
} from "@grasp-os/shared/home-preferences";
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
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import {
  CalendarIcon,
  ClockIcon,
  EyeOffIcon,
  Icon,
  MapPinIcon,
  UsersIcon,
  VideoIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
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
import { useState } from "react";
import type { ReactNode } from "react";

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
// demo cards and EventDraft onto Damsko:
// - Meeting: structured icon-led rows (when + proximity chip when close,
//   where as room and/or video call, who as an attendees pill with per-person
//   invitation answers on hover/focus + organiser + the person's own answer),
//   cleaned plain-text description separated by a hairline with Show more,
//   quiet "Open in Google Calendar" / "Open in Outlook" link, and "Join" as
//   the card's one primary action when a video call is today.
// - Mail: a quiet inset row for the thread (sender avatar, subject, sender
//   and time/message count) and a short plain excerpt, with no draft and
//   no Send button yet.
// Mail cards carry "Don't show similar" as a round icon button in the
// card's foot alongside the card's own tools: one press adds a server-built
// rule to "Don't show me" and puts the card aside; disabled with a one-line
// tooltip once 20 rules are kept.

const styles = stylex.create({
  // Structured detail rows (when, where, who), ported from draft-card.tsx.
  lines: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "start",
    columnGap: space["3"],
    rowGap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  line: {
    display: "contents",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  lineMark: {
    display: "flex",
    alignItems: "center",
    height: font.textSmLine,
    color: colors.mutedForeground,
  },
  lineBody: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    minWidth: 0,
  },
  muted: { color: colors.mutedForeground },
  // Hairline-separated description context below the meeting's structured facts.
  context: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlockStart: space["3"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  description: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    hyphens: "none",
  },
  moreLink: { marginInlineStart: space["1"] },
  openRow: {
    display: "flex",
    alignItems: "center",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // Quiet inset frame for a mail thread row, matching the demo's Inset.
  inset: { paddingInline: space["1"] },
  centred: { alignSelf: "center" },
  lineFlex: { flexBasis: 0, flexGrow: 1, minWidth: 0 },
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
    minWidth: "15rem",
    maxWidth: "20rem",
  },
  peekHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  peekList: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    maxHeight: "14rem",
    overflowY: "auto",
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  peekPerson: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minWidth: 0,
  },
  peekIdentity: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    flexGrow: 1,
  },
  peekName: {
    display: "flex",
    alignItems: "baseline",
    gap: space["1"],
    minWidth: 0,
  },
});

const minuteMs = 60_000;
const soonMaxMinutes = 60;
const descriptionCutLines = 3;
const descriptionCutChars = 220;
const lastPartWord = /\S+$/u;

type MeetingEntry = Extract<HomeBriefEntry, { kind: "meeting" }>;

/** Cuts a cleaned meeting description to a few calm non-empty lines, ending on a whole word. */
const cutDescription = (text: string): { start: string; cut: boolean } => {
  const taken: string[] = [];
  let nonEmpty = 0;
  for (const line of text.split("\n")) {
    if (line.trim() !== "") {
      if (nonEmpty >= descriptionCutLines) {
        break;
      }
      nonEmpty += 1;
    }
    taken.push(line);
  }
  while (taken.at(-1)?.trim() === "") {
    taken.pop();
  }
  const start = taken.join("\n").slice(0, descriptionCutChars);
  if (start.length >= text.length) {
    return { start: text, cut: false };
  }
  const inWord = /\S/u.test(text.charAt(start.length));
  const whole = inWord ? start.replace(lastPartWord, "") : start;
  return { start: (whole === "" ? start : whole).trimEnd(), cut: true };
};

/** Provider name for a validated conferencing link, or undefined for generic hosts. */
const videoProviderOf = (joinUrl: string): string | undefined => {
  const host = URL.parse(joinUrl)?.hostname.toLowerCase() ?? "";
  if (host === "meet.google.com") {
    return "Google Meet";
  }
  if (host === "teams.microsoft.com" || host === "teams.live.com") {
    return "Microsoft Teams";
  }
  if (host === "zoom.us" || host.endsWith(".zoom.us")) {
    return "Zoom";
  }
  if (host === "webex.com" || host.endsWith(".webex.com")) {
    return "Webex";
  }
  if (host === "whereby.com") {
    return "Whereby";
  }
  return undefined;
};

/** Calendar product name for a validated event link. */
const calendarAppOf = (eventUrl: string): string => {
  const host = URL.parse(eventUrl)?.hostname.toLowerCase() ?? "";
  if (host === "calendar.google.com") {
    return "Google Calendar";
  }
  return "Outlook";
};

/** One structured detail row of a meeting card: muted icon beside its content. */
const DetailRow = ({
  icon,
  label,
  children,
}: {
  icon: IconData;
  label?: string;
  children: ReactNode;
}) => (
  <li {...stylex.props(styles.line)}>
    <span
      {...(label === undefined
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": label })}
      {...stylex.props(styles.lineMark)}
    >
      <Icon icon={icon} />
    </span>
    <span {...stylex.props(styles.lineBody)}>{children}</span>
  </li>
);

/** Meeting timing: formatted day/time, optional duration, proximity label, and whether it is today. */
const useMeetingTiming = (entry: MeetingEntry | null, now: Date) => {
  const { t } = useLingui();
  if (entry === null || entry.at === null) {
    return {
      when: null,
      length: null,
      proximity: null,
      isToday: false,
    };
  }
  const start = new Date(entry.at);
  const end = entry.end === null ? null : new Date(entry.end);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isToday = start.toDateString() === now.toDateString();
  const isTomorrow = start.toDateString() === tomorrow.toDateString();
  const startClock = formatTime(start);
  const endClock = end === null ? null : formatTime(end);
  const durationMs = end === null ? 0 : end.getTime() - start.getTime();
  const length = durationMs > 0 ? formatDuration(durationMs, "narrow") : null;
  const clockSpan =
    endClock === null ? startClock : `${startClock} – ${endClock}`;
  let when: string;
  if (isToday) {
    when = t({
      message: `Today, ${clockSpan}`,
      context: "a meeting's day and time",
    });
  } else if (isTomorrow) {
    when = t({
      message: `Tomorrow, ${clockSpan}`,
      context: "a meeting's day and time",
    });
  } else {
    when =
      endClock === null
        ? formatDateTime(start)
        : `${formatDateTime(start)} – ${endClock}`;
  }
  const untilStartMs = start.getTime() - now.getTime();
  const inProgress =
    untilStartMs <= 0 && end !== null && now.getTime() < end.getTime();
  let proximity: string | null = null;
  if (inProgress) {
    proximity = t({ message: "Now", context: "a meeting is happening now" });
  } else if (untilStartMs > 0 && untilStartMs <= soonMaxMinutes * minuteMs) {
    const minutes = Math.max(1, Math.round(untilStartMs / minuteMs));
    proximity = t({
      message: `in ${minutes} min`,
      context: "how soon a meeting starts",
    });
  }
  return {
    when,
    length,
    proximity,
    isToday: isToday || inProgress,
  };
};

/** Quiet status badge for an attendee's or owner's invitation answer. */
const AnswerBadge = ({ response }: { response: BriefAttendeeResponse }) => {
  const { t } = useLingui();
  if (response === "accepted") {
    return (
      <Badge dot size="sm" variant="success">
        {t({ message: "Accepted", context: "an invitation's answer" })}
      </Badge>
    );
  }
  if (response === "tentative") {
    return (
      <Badge dot size="sm" variant="warning">
        {t({ message: "Maybe", context: "an invitation's answer" })}
      </Badge>
    );
  }
  if (response === "declined") {
    return (
      <Badge dot size="sm" variant="default">
        {t({ message: "Declined", context: "an invitation's answer" })}
      </Badge>
    );
  }
  return (
    <Badge dot size="sm" variant="default">
      {t({ message: "Not answered", context: "an invitation's answer" })}
    </Badge>
  );
};

/** First two attendee first names ("Sarah, Tom +1"); hovered or focused, all attendees with answers. */
const AttendeesPill = ({
  attendees,
  organizer,
}: {
  attendees: readonly BriefAttendee[];
  organizer: string | null;
}) => {
  const { t } = useLingui();
  if (attendees.length === 0) {
    return null;
  }
  const first = attendees
    .slice(0, 2)
    .map(({ name }) => name.split(/\s+/u)[0] ?? name);
  const rest = attendees.length - first.length;
  const names = first.join(", ");
  const summary = rest > 0 ? t`${names} +${rest}` : names;
  const count = attendees.length;
  const organizerLower = organizer?.toLowerCase() ?? "";
  return (
    <HoverCard openDelay={150}>
      <HoverCardTrigger asChild variant="default">
        <button
          aria-label={t`Attendees: ${summary}`}
          type="button"
          {...stylex.props(styles.peopleButton, focusRing)}
        >
          <AvatarGroup
            items={attendees.map(({ name }) => ({ name }))}
            max={3}
            size="2xs"
          />
          <span {...stylex.props(styles.peopleNames)}>{summary}</span>
        </button>
      </HoverCardTrigger>
      <HoverCardContent width="content">
        <div {...stylex.props(styles.peek)}>
          <div {...stylex.props(styles.peekHead)}>
            <Text as="span" color="muted" size="xs">
              {plural(count, { one: "# person", other: "# people" })}
            </Text>
          </div>
          <ul aria-label={t`Who comes`} {...stylex.props(styles.peekList)}>
            {attendees.map(({ name, response }) => {
              const isOrg =
                organizerLower !== "" && name.toLowerCase() === organizerLower;
              return (
                <li key={name} {...stylex.props(styles.peekPerson)}>
                  <span {...stylex.props(styles.peekIdentity)}>
                    <Avatar decorative name={name} size="xs">
                      <AvatarFallback />
                    </Avatar>
                    <span {...stylex.props(styles.peekName)}>
                      <Text as="span" size="sm" style={styles.block} truncate>
                        {name}
                      </Text>
                      {isOrg ? (
                        <Text as="span" color="muted" size="xs">
                          {t({
                            message: "Organiser",
                            context: "who organised a calendar meeting",
                          })}
                        </Text>
                      ) : null}
                    </span>
                  </span>
                  <AnswerBadge response={response} />
                </li>
              );
            })}
          </ul>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
};

/** Expandable plain-text description under a hairline, untrusted text only (never HTML or links). */
const DescriptionBlock = ({ text }: { text: string }) => {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const { start, cut } = cutDescription(text);
  return (
    <div {...stylex.props(styles.context)}>
      <p {...stylex.props(styles.description)}>
        {expanded || !cut ? text : `${start}…`}
        {cut ? (
          <Link asChild style={styles.moreLink}>
            <button
              aria-expanded={expanded}
              onClick={() => {
                setExpanded(!expanded);
              }}
              type="button"
            >
              {expanded ? t`Show less` : t`Show more`}
            </button>
          </Link>
        ) : null}
      </p>
    </div>
  );
};

/** Who comes row: attendees pill, organiser text, and the person's own answer when notable. */
const PeopleRow = ({ entry }: { entry: MeetingEntry }) => {
  const { t } = useLingui();
  const organizerName = entry.organizer;
  const ownAnswer: BriefAttendeeResponse | null =
    entry.myResponse === "pending" ||
    entry.myResponse === "tentative" ||
    entry.myResponse === "declined"
      ? entry.myResponse
      : null;
  if (entry.attendees.length === 0 && organizerName === null) {
    return null;
  }
  return (
    <DetailRow
      icon={UsersIcon}
      label={t({ message: "Who comes", context: "a meeting's people" })}
    >
      <AttendeesPill attendees={entry.attendees} organizer={organizerName} />
      {organizerName !== null && entry.myResponse !== "organizer" ? (
        <Text as="span" color="muted" size="xs">
          {t`Organised by ${organizerName}`}
        </Text>
      ) : null}
      {ownAnswer === null ? null : <AnswerBadge response={ownAnswer} />}
    </DetailRow>
  );
};

/** Meeting card content: structured when/where/who rows, cleaned description, and calendar link. */
const MeetingDetails = ({
  entry,
  when,
  length,
  proximity,
}: {
  entry: MeetingEntry;
  when: string | null;
  length: string | null;
  proximity: string | null;
}) => {
  const { t } = useLingui();
  const videoName =
    entry.joinUrl === null
      ? undefined
      : (videoProviderOf(entry.joinUrl) ??
        t({ message: "Video call", context: "a meeting's video link" }));
  const isBare =
    entry.location === null &&
    entry.joinUrl === null &&
    entry.attendees.length === 0 &&
    entry.organizer === null &&
    entry.description === null;
  const calendarApp =
    entry.eventUrl === null ? undefined : calendarAppOf(entry.eventUrl);
  return (
    <>
      <ul {...stylex.props(styles.lines)}>
        {when === null ? null : (
          <DetailRow icon={ClockIcon}>
            <span>{when}</span>
            {length === null ? null : (
              <span {...stylex.props(styles.muted)}>· {length}</span>
            )}
            {proximity === null ? null : (
              <Badge size="sm" variant="info">
                {proximity}
              </Badge>
            )}
          </DetailRow>
        )}
        {entry.location === null ? null : (
          <DetailRow
            icon={MapPinIcon}
            label={t({ message: "Where", context: "a meeting's place" })}
          >
            <span>{entry.location}</span>
          </DetailRow>
        )}
        {videoName === undefined ? null : (
          <DetailRow
            icon={VideoIcon}
            label={t({
              message: "Video call",
              context: "a meeting's video link",
            })}
          >
            <span>{videoName}</span>
          </DetailRow>
        )}
        <PeopleRow entry={entry} />
        {isBare ? (
          <DetailRow icon={CalendarIcon}>
            <span {...stylex.props(styles.muted)}>
              {t`Only on your calendar`}
            </span>
          </DetailRow>
        ) : null}
      </ul>
      {entry.description === null ? null : (
        <DescriptionBlock text={entry.description} />
      )}
      {entry.eventUrl !== null && calendarApp !== undefined ? (
        <div {...stylex.props(styles.openRow)}>
          <Link external href={entry.eventUrl}>
            {t`Open in ${calendarApp}`}
          </Link>
        </div>
      ) : null}
    </>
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
 * The body of a Home brief card (meeting or mail reply), with Join (for a
 * meeting today with a video call) or "Don't show similar" (for a mail reply)
 * alongside the card's own tools in its foot.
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
  const now = useMinute();
  const { title } = item;
  const muteLabel = t`Don't show similar`;
  const fullReason = muteFull
    ? t`Your Don't show me list is full. Remove one in Home preferences.`
    : undefined;
  const disabled = act.busy || muteFull;
  const meetingTiming = useMeetingTiming(
    entry.kind === "meeting" ? entry : null,
    now
  );
  const joinHref =
    entry.kind === "meeting" && meetingTiming.isToday && entry.joinUrl !== null
      ? entry.joinUrl
      : null;
  return (
    <div {...stylex.props(cardStyles.parts)}>
      {entry.kind === "meeting" ? (
        <MeetingDetails
          entry={entry}
          length={meetingTiming.length}
          proximity={meetingTiming.proximity}
          when={meetingTiming.when}
        />
      ) : (
        <MailDetails entry={entry} fallbackTitle={title} />
      )}
      <div {...stylex.props(cardStyles.foot)}>
        {joinHref === null ? null : (
          <Button asChild>
            <a href={joinHref} rel="noopener noreferrer" target="_blank">
              <Icon icon={VideoIcon} />
              {t({ message: "Join", context: "joins a video meeting" })}
            </a>
          </Button>
        )}
        {entry.kind === "reply" ? (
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
        ) : null}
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
