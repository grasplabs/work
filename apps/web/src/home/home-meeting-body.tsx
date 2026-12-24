import type {
  BriefAttendee,
  BriefResponse,
  HomeBriefEntry,
} from "@grasp-os/shared/home-preferences";
import type { BriefItem } from "@grasp-os/shared/waiting";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import {
  CalendarIcon,
  ClockIcon,
  Icon,
  MailIcon,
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

import { cutOf } from "../chat/held-summary.ts";
import { formatList, formatMeetingTime } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { CardFoot } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import { layout } from "./home-mail-styles.ts";

// The body of a meeting from the person's Home brief, today or tomorrow,
// ported from EventDraft onto Damsko: structured icon-led rows (when +
// proximity chip when close, where as room and/or video call, who as an
// attendees pill with per-person invitation answers on hover/focus +
// organiser + the person's own answer), cleaned plain-text description
// separated by a hairline with Show more, quiet "Open in Google Calendar" /
// "Open in Outlook" link, and "Join" as the card's one primary action when a
// video call is today.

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
  // Single-line rows (when, who) never wrap onto a second line; secondary
  // detail drops via container query on narrow cards before anything truncates.
  lineBodySingle: {
    flexWrap: "nowrap",
  },
  inlineText: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  noShrink: {
    flexShrink: 0,
  },
  // Secondary row detail ("· 45m", inline "Organised by …") hides when the
  // card is narrow (< 24rem), keeping the when and who rows on one line.
  hideNarrow: {
    display: {
      default: "block",
      "@container (width < 24rem)": "none",
    },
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
  centred: { alignSelf: "center" },
  lineFlex: { flexBasis: 0, flexGrow: 1, minWidth: 0 },
  block: { display: "block" },
  // Attendees pill trigger: neutral tinted pill showing names + "+N" only.
  peopleButton: {
    display: "inline-flex",
    alignItems: "center",
    minWidth: 0,
    maxWidth: "100%",
    height: size.badgeHeight,
    margin: 0,
    paddingInline: space["3"],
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
    minWidth: 0,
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
    flexDirection: "column",
    gap: space["1"],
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

type MeetingEntry = Extract<HomeBriefEntry, { kind: "meeting" }>;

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
  if (host === "calendar.google.com" || host === "www.google.com") {
    return "Google Calendar";
  }
  return "Outlook";
};

/** One structured detail row of a meeting card: muted icon beside its content. */
const DetailRow = ({
  icon,
  label,
  singleLine = false,
  children,
}: {
  icon: IconData;
  label?: string;
  singleLine?: boolean;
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
    <span
      {...stylex.props(styles.lineBody, singleLine && styles.lineBodySingle)}
    >
      {children}
    </span>
  </li>
);

/** Quiet status badge for a known invitation answer (none for organizer or unknown). */
const AnswerBadge = ({
  response,
}: {
  response: Exclude<BriefResponse, "organizer">;
}) => {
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

/** First two attendee names as written ("Thomas Vermeer and Sophie Bakker +1"); hovered or focused, all attendees with answers. */
const AttendeesPill = ({
  attendees,
  organizer: organizerName,
  myResponse,
}: {
  attendees: readonly BriefAttendee[];
  organizer: string | null;
  myResponse: BriefResponse | null;
}) => {
  const { t } = useLingui();
  if (attendees.length === 0) {
    return null;
  }
  const first = attendees.slice(0, 2).map(({ name }) => name);
  const rest = attendees.length - first.length;
  const names = formatList(first);
  const summary = rest > 0 ? t`${names} +${rest}` : names;
  const count = attendees.length;
  const organizerLower = organizerName?.toLowerCase() ?? "";
  return (
    <HoverCard openDelay={150}>
      <HoverCardTrigger asChild variant="default">
        <button
          aria-label={t`Attendees: ${summary}`}
          type="button"
          {...stylex.props(styles.peopleButton, focusRing)}
        >
          <span {...stylex.props(styles.peopleNames)}>{summary}</span>
        </button>
      </HoverCardTrigger>
      <HoverCardContent width="content">
        <div {...stylex.props(styles.peek)}>
          <div {...stylex.props(styles.peekHead)}>
            <Text as="span" color="muted" size="xs">
              {plural(count, { one: "# person", other: "# people" })}
            </Text>
            {organizerName !== null && myResponse !== "organizer" ? (
              <Text as="span" color="muted" size="xs">
                {t`Organized by ${organizerName}`}
              </Text>
            ) : null}
          </div>
          <ul aria-label={t`Who comes`} {...stylex.props(styles.peekList)}>
            {attendees.map(({ name, response }) => {
              const isOrg =
                response === "organizer" ||
                (organizerLower !== "" &&
                  name.toLowerCase() === organizerLower);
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
                            message: "Organizer",
                            context: "who organized a calendar meeting",
                          })}
                        </Text>
                      ) : null}
                    </span>
                  </span>
                  {response === null || response === "organizer" ? null : (
                    <AnswerBadge response={response} />
                  )}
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
  const { start, cut } = cutOf(text);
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
  const showOrganizer =
    organizerName !== null && entry.myResponse !== "organizer";
  const ownAnswer: Exclude<BriefResponse, "organizer"> | null =
    entry.myResponse === "pending" ||
    entry.myResponse === "tentative" ||
    entry.myResponse === "declined"
      ? entry.myResponse
      : null;
  if (entry.attendees.length === 0 && !showOrganizer && ownAnswer === null) {
    return null;
  }
  const hasPeek = entry.attendees.length > 0;
  return (
    <DetailRow
      icon={UsersIcon}
      label={t({ message: "Who comes", context: "a meeting's people" })}
      singleLine
    >
      <AttendeesPill
        attendees={entry.attendees}
        myResponse={entry.myResponse}
        organizer={organizerName}
      />
      {showOrganizer ? (
        <span
          {...stylex.props(
            styles.inlineText,
            styles.muted,
            hasPeek && styles.hideNarrow
          )}
        >
          <Text as="span" color="muted" size="xs">
            {t`Organized by ${organizerName}`}
          </Text>
        </span>
      ) : null}
      {ownAnswer === null ? null : (
        <span {...stylex.props(styles.noShrink)}>
          <AnswerBadge response={ownAnswer} />
        </span>
      )}
    </DetailRow>
  );
};

/** Meeting card content: structured when/where/who/mail rows, cleaned description, and calendar link. */
const MeetingDetails = ({
  entry,
  mail,
  when,
  length,
  proximity,
}: {
  entry: MeetingEntry;
  mail: BriefItem["meetingMail"];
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
  // A meeting with no attendees, no description, no call link, no room, and no mail says so in one line.
  const noContext =
    entry.location === null &&
    entry.joinUrl === null &&
    entry.attendees.length === 0 &&
    entry.description === null &&
    mail === undefined;
  const calendarApp =
    entry.eventUrl === null ? undefined : calendarAppOf(entry.eventUrl);
  return (
    <>
      <ul {...stylex.props(styles.lines)}>
        {when === null ? null : (
          <DetailRow icon={ClockIcon} singleLine>
            <span {...stylex.props(styles.inlineText)}>{when}</span>
            {length === null ? null : (
              <span
                {...stylex.props(
                  styles.muted,
                  styles.noShrink,
                  styles.hideNarrow
                )}
              >
                · {length}
              </span>
            )}
            {proximity === null ? null : (
              <span {...stylex.props(styles.noShrink)}>
                <Badge size="sm" variant="info">
                  {proximity}
                </Badge>
              </span>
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
        {mail?.map(({ title, url }) => (
          <DetailRow icon={MailIcon} key={url}>
            <Link external href={url}>
              {title}
            </Link>
          </DetailRow>
        ))}
        {noContext ? (
          <DetailRow icon={CalendarIcon}>
            <span {...stylex.props(styles.muted)}>
              {t`No context was found for this meeting.`}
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

/**
 * The body of a meeting from the person's Home brief, with Join (today, with
 * a video call) before the card's own tools in its foot.
 */
export const HomeMeetingBody = ({
  act,
  entry,
  mail,
  prep,
}: {
  mail: BriefItem["meetingMail"];
  prep: readonly string[] | undefined;
  act: CardAct;
  entry: Extract<HomeBriefEntry, { kind: "meeting" }>;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const { when, length, proximity, canJoin } = formatMeetingTime(
    entry.at,
    entry.end,
    now
  );
  return (
    <>
      <div
        {...stylex.props(
          layout.section,
          layout.ruled,
          layout.edge,
          cardStyles.parts
        )}
      >
        <MeetingDetails
          entry={entry}
          length={length}
          mail={mail}
          proximity={proximity}
          when={when}
        />
        {prep !== undefined &&
        entry.at !== null &&
        Date.parse(entry.at) > now.getTime() ? (
          <div {...stylex.props(styles.context)}>
            <Text as="span" color="muted" size="xs">{t`From the Brain`}</Text>
            {prep.map((fact) => (
              <p key={fact} {...stylex.props(styles.description)}>
                {fact}
              </p>
            ))}
          </div>
        ) : null}
      </div>
      <CardFoot act={act}>
        {canJoin && entry.joinUrl !== null ? (
          <Button asChild size="sm">
            <a href={entry.joinUrl} rel="noopener noreferrer" target="_blank">
              <Icon icon={VideoIcon} />
              {t({ message: "Join", context: "joins a video meeting" })}
            </a>
          </Button>
        ) : null}
      </CardFoot>
    </>
  );
};
