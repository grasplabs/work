import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import { Text } from "@grasp-os/ui/components/text";
import { ClockIcon, Icon, MailIcon, VideoIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import {
  AttioLogo,
  GmailLogo,
  GoogleCalendarLogo,
  GoogleDriveLogo,
  GoogleMeetLogo,
  GranolaLogo,
} from "../../connections/brand-logos.ts";
import { Pill } from "../pill.tsx";
import type { PillTone } from "../pill.tsx";
import {
  Face,
  Peek,
  PeekLead,
  PeekList,
  PeekOpen,
  PeekRow,
  PeekSlot,
  PeekTile,
} from "./peek.tsx";
import { photoOf } from "./photos.ts";
import type {
  LabDay,
  LabPerson,
  LabSource,
  LabSourceKind,
} from "./sample-cards.ts";

// The data on a card as pills that say more when rested on (lab.tsx):
// a source is its app's pill, in a tone near the brand's own, its logo
// before its words, and it opens the record itself; resting on it shows
// what the record holds. The meeting's time shows the day round it as the
// calendar does; a figure shows where it came from and when; a person
// shows their role, what they care about and their last mail.

// A trigger round a pill: a box of its own, so the link's line adds no
// room under the pill and it stays centred where it stands.
const inline = stylex.create({ trigger: { display: "inline-flex" } });

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // A source's icon alone at rest; resting on it opens its full context.
  iconChip: {
    display: "inline-grid",
    placeItems: "center",
    width: sizes.badgeLabelHeight,
    height: sizes.badgeLabelHeight,
    padding: 0,
    margin: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.card,
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    boxShadow: sizes.borderStrong,
    cursor: "default",
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
});

/** Each app: its name, its mark, and the pill tone nearest its own colour (Attio's is ink). */
const apps: Record<
  LabSourceKind,
  { name: string; logo: IconData; tone: PillTone }
> = {
  drive: { name: "Google Drive", logo: GoogleDriveLogo, tone: "warning" },
  gmail: { name: "Gmail", logo: GmailLogo, tone: "destructive" },
  attio: { name: "Attio", logo: AttioLogo, tone: "default" },
  granola: { name: "Granola", logo: GranolaLogo, tone: "success" },
  calendar: { name: "Google Calendar", logo: GoogleCalendarLogo, tone: "info" },
  meet: { name: "Google Meet", logo: GoogleMeetLogo, tone: "success" },
};

/** An app's pill: its mark leading, concentric, and its words, on a tone near its own colour. */
export const AppPill = ({
  kind,
  value,
  children,
}: {
  kind: LabSourceKind;
  /** A figure the app holds, after the words as their value. */
  value?: ReactNode;
  children: ReactNode;
}) => {
  const app = apps[kind];
  return (
    <Pill
      lead={{ logo: app.logo, name: app.name }}
      tone={app.tone}
      value={value}
    >
      {children}
    </Pill>
  );
};

/** The pill as it was before Haz's geometry, for the board's comparison: padding alone, the mark among the words. */
export const OldAppPill = ({
  kind,
  children,
}: {
  kind: LabSourceKind;
  children: ReactNode;
}) => {
  const app = apps[kind];
  return (
    <Badge variant={app.tone === "default" ? "info" : app.tone}>
      <BrandIcon
        decorative
        logo={app.logo}
        name={app.name}
        size="xs"
        tile={false}
      />{" "}
      {children}
    </Badge>
  );
};

/** A 28px app tile for hover card headers. */
const AppTile = ({ kind }: { kind: LabSourceKind }) => {
  const app = apps[kind];
  return (
    <PeekTile>
      <BrandIcon
        decorative
        logo={app.logo}
        name={app.name}
        size="xs"
        tile={false}
      />
    </PeekTile>
  );
};

/** What a source's hover card holds: 28px app tile, title + app/date, top-right Open, and excerpt. */
export const SourcePeek = ({ source }: { source: LabSource }) => {
  const { t } = useLingui();
  const app = apps[source.kind].name;
  return (
    <Peek>
      <PeekLead
        action={<PeekOpen ariaLabel={t`Open in ${app}`} href={source.href} />}
        media={<AppTile kind={source.kind} />}
        meta={`${app} · ${source.when}`}
        name={source.title}
      />
      <Text as="p" color="muted" size="sm">
        {source.snippet}
      </Text>
    </Peek>
  );
};

/** A source as its app's icon alone; rested on, its full context and link to open it. */
export const SourcePill = ({ source }: { source: LabSource }) => {
  const app = apps[source.kind];
  return (
    <HoverCard openDelay={150}>
      <HoverCardTrigger asChild style={inline.trigger} variant="default">
        <button
          aria-label={`${app.name}: ${source.label}`}
          type="button"
          {...stylex.props(styles.iconChip, focusRing)}
        >
          <BrandIcon
            decorative
            logo={app.logo}
            name={app.name}
            size="xs"
            tile={false}
          />
        </button>
      </HoverCardTrigger>
      <HoverCardContent>
        <SourcePeek source={source} />
      </HoverCardContent>
    </HoverCard>
  );
};

/** A card's sources, in a row of their own under what they back. */
export const SourcesRow = ({ sources }: { sources: readonly LabSource[] }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.row)}>
      <Text as="span" color="muted" size="sm">
        {t({ message: "Sources", context: "where a card's facts came from" })}
      </Text>
      {sources.map((source) => (
        <SourcePill key={`${source.kind}:${source.label}`} source={source} />
      ))}
    </div>
  );
};

/** What the time's hover card holds: calendar tile, time + Today, top-right Join, and the day's slots. */
export const TimePeek = ({ meeting }: { meeting: LabDay["meeting"] }) => {
  const { t } = useLingui();
  return (
    <Peek>
      <PeekLead
        action={
          <Button asChild size="xs" variant="outline">
            <a
              href={meeting.joinHref}
              rel="noopener noreferrer"
              target="_blank"
            >
              <Icon icon={VideoIcon} />
              {t({ message: "Join", context: "joins a video meeting" })}
            </a>
          </Button>
        }
        media={<AppTile kind="calendar" />}
        meta={t({ message: "Today", context: "the calendar's day" })}
        name={meeting.span}
      />
      <PeekList label={t({ message: "Today", context: "the calendar's day" })}>
        {meeting.day.map((event) => (
          <PeekSlot
            key={event.time}
            now={event.current === true}
            time={event.time}
            title={event.title}
          />
        ))}
      </PeekList>
    </Peek>
  );
};

/** The meeting's time; rested on, the day round it as the calendar shows it. */
export const TimePill = ({ meeting }: { meeting: LabDay["meeting"] }) => (
  <HoverCard openDelay={150}>
    <HoverCardTrigger
      href={meeting.calendarHref}
      style={inline.trigger}
      variant="default"
    >
      <Pill lead={{ icon: ClockIcon }}>{meeting.span}</Pill>
    </HoverCardTrigger>
    <HoverCardContent width="content">
      <TimePeek meeting={meeting} />
    </HoverCardContent>
  </HoverCard>
);

/** Where the meeting is: Meet's own pill, a link to join. */
export const MeetPill = ({ href }: { href: string }) => (
  <a href={href} rel="noopener noreferrer" target="_blank">
    <AppPill kind="meet">Google Meet</AppPill>
  </a>
);

/** What a figure's hover card holds: app tile, figure snippet + updated time, and top-right Open. */
export const FigurePeek = ({ source }: { source: LabSource }) => {
  const { t } = useLingui();
  const app = apps[source.kind].name;
  const { when } = source;
  return (
    <Peek>
      <PeekLead
        action={<PeekOpen ariaLabel={t`Open in ${app}`} href={source.href} />}
        media={<AppTile kind={source.kind} />}
        meta={t`${app} · updated ${when}`}
        name={source.snippet}
      />
    </Peek>
  );
};

/** A figure, large; rested on, where it came from and when. */
export const FigureHover = ({
  children,
  source,
}: {
  children: ReactNode;
  source: LabSource;
}) => (
  <HoverCard openDelay={150}>
    <HoverCardTrigger
      href={source.href}
      style={inline.trigger}
      variant="default"
    >
      {children}
    </HoverCardTrigger>
    <HoverCardContent>
      <FigurePeek source={source} />
    </HoverCardContent>
  </HoverCard>
);

/** Each answer to the invitation, as a quiet status: a dot in its colour beside the word. */
const Answer = ({ rsvp }: { rsvp: LabPerson["rsvp"] }) => {
  const { t } = useLingui();
  if (rsvp === "accepted") {
    return (
      <Pill dot size="sm" tone="success">
        {t({ message: "Accepted", context: "an invitation's answer" })}
      </Pill>
    );
  }
  if (rsvp === "maybe") {
    return (
      <Pill dot size="sm" tone="warning">
        {t({ message: "Maybe", context: "an invitation's answer" })}
      </Pill>
    );
  }
  return (
    <Pill dot size="sm">
      {t({ message: "Not answered", context: "an invitation's answer" })}
    </Pill>
  );
};

/**
 * Who comes to a meeting, as its hover card holds them: how many and the
 * meeting's name, then a row each at one height (face, name, one line of
 * who they are, their answer), each row opening their latest mail, and the
 * meeting itself in Google Calendar at the foot.
 */
export const PeoplePeek = ({
  people,
  meeting,
  href,
}: {
  people: readonly LabPerson[];
  meeting: string;
  href: string;
}) => {
  const { t } = useLingui();
  const count = people.length;
  return (
    <Peek>
      <PeekLead
        action={<PeekOpen ariaLabel={t`Open in Google Calendar`} href={href} />}
        media={<AppTile kind="calendar" />}
        meta={plural(count, { one: "# person", other: "# people" })}
        name={meeting}
      />
      <PeekList label={t`Who comes`}>
        {people.map((person) => {
          const { name } = person;
          return (
            <li key={name}>
              <PeekRow
                end={<Answer rsvp={person.rsvp} />}
                href={person.mailHref}
                label={t`${name}: open their latest mail`}
                media={<Face name={person.name} />}
                meta={person.role}
                name={
                  <>
                    {person.name}
                    {person.you === true ? (
                      <Text as="span" color="muted" size="sm">
                        {` · ${t({ message: "You", context: "the person looking, in a list of people" })}`}
                      </Text>
                    ) : null}
                  </>
                }
                opens={MailIcon}
              />
            </li>
          );
        })}
      </PeekList>
    </Peek>
  );
};

/** The people in a meeting as one pill: their faces and the first names ("Thomas, Sophie +1"); rested on, who comes. */
export const PeopleHover = ({
  people,
  href,
  meeting,
}: {
  people: readonly LabPerson[];
  href: string;
  meeting: string;
}) => {
  const { t } = useLingui();
  const first = people
    .slice(0, 2)
    .map(({ name }) => name.split(" ")[0] ?? name);
  const rest = people.length - first.length;
  const names = first.join(", ");
  return (
    <HoverCard openDelay={150}>
      <HoverCardTrigger href={href} style={inline.trigger} variant="default">
        <Pill lead={{ people: people.map(({ name }) => name) }}>
          {rest > 0 ? t`${names} +${rest}` : names}
        </Pill>
      </HoverCardTrigger>
      <HoverCardContent width="content">
        <PeoplePeek href={href} meeting={meeting} people={people} />
      </HoverCardContent>
    </HoverCard>
  );
};

/** What a person's hover card holds: 28px face, name + role, top-right Open, what they care about and last mail. */
export const PersonPeek = ({ person }: { person: LabPerson }) => {
  const { t } = useLingui();
  const mail = person.lastMail;
  return (
    <Peek>
      <PeekLead
        action={<PeekOpen ariaLabel={t`Open in Attio`} href={person.href} />}
        media={<Face name={person.name} />}
        meta={person.role}
        name={person.name}
      />
      <Text as="p" size="sm">
        {person.cares}
      </Text>
      {mail === "" ? null : (
        <Text as="p" color="muted" size="xs">
          {t`Last mail: ${mail}`}
        </Text>
      )}
    </Peek>
  );
};

/** A person's face; rested on, their role, what they care about and their last mail. */
export const PersonHover = ({
  person,
  size = "sm",
  pill = false,
}: {
  person: LabPerson;
  size?: "sm" | "lg";
  /** As a pill, the face leading the first name, in place of the face alone. */
  pill?: boolean;
}) => (
  <HoverCard openDelay={150}>
    <HoverCardTrigger
      href={person.href}
      style={inline.trigger}
      variant="default"
    >
      {pill ? (
        <Pill lead={{ person: person.name }}>{person.name.split(" ")[0]}</Pill>
      ) : (
        <Avatar name={person.name} size={size}>
          <AvatarImage src={photoOf(person.name)} />
          <AvatarFallback />
        </Avatar>
      )}
    </HoverCardTrigger>
    <HoverCardContent>
      <PersonPeek person={person} />
    </HoverCardContent>
  </HoverCard>
);
