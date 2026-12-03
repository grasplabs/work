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
  HoverCardDescription,
  HoverCardTitle,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowUpRightIcon,
  Icon,
  PaperclipIcon,
  SparklesIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import {
  AttioLogo,
  GmailLogo,
  GoogleCalendarLogo,
  GranolaLogo,
} from "../../connections/brand-logos.ts";
import { Pill } from "../pill.tsx";
import type { BasisDay, MailThread } from "./basis-data.ts";
import { Cell, Section } from "./basis-parts.tsx";
import type { LabDay } from "./lab-day.ts";

// Basis 2: a source's hover card that shows what the source holds, as
// the Brain holds it. Gmail in three states (in the Brain, still syncing,
// not connected) and four layouts; Calendar, Granola and Attio smaller.
// Each cell shows the card open, then the pill that opens it live.
//
// How the Inbox will know which state: the person's connections
// (`connections.list`) say whether Google is connected; native sync
// keeps Gmail, Calendar and Drive in the person's own Brain, and its
// state per feed (`listing`, `relisting`, `changes`, `syncedAt`) says
// whether a first listing is still running; whether one thread is in
// the Brain is a lookup of its source ID there. None of that is read
// here yet: the states are sample data shaped to take it.

// A trigger round a pill: a box of its own, so the link's line adds no
// room under the pill and it stays centred where it stands.
const inline = stylex.create({ trigger: { display: "inline-flex" } });

const styles = stylex.create({
  peek: { display: "flex", flexDirection: "column", gap: space["3"] },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  who: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
  },
  points: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    paddingInlineStart: space["5"],
  },
  // A hover card's width, so a card shown open reads at the width it opens at.
  open: { maxWidth: "22rem" },
});

/** A card's content shown open, then the pill that opens it on rest. */
const Shown = ({
  trigger,
  href,
  children,
}: {
  trigger: ReactNode;
  href: string;
  children: ReactNode;
}) => (
  <>
    <span {...stylex.props(styles.open)}>
      <Card size="sm" variant="outline">
        {children}
      </Card>
    </span>
    <span>
      <HoverCard>
        <HoverCardTrigger href={href} style={inline.trigger} variant="default">
          {trigger}
        </HoverCardTrigger>
        <HoverCardContent>{children}</HoverCardContent>
      </HoverCard>
    </span>
  </>
);

const gmailPill = (thread: MailThread) => (
  <Pill lead={{ logo: GmailLogo, name: "Gmail" }} tone="destructive">
    {thread.from.name.split(" ")[0]}
  </Pill>
);

/** Who wrote, and when. */
const Sender = ({ thread }: { thread: MailThread }) => (
  <div {...stylex.props(styles.who)}>
    <Avatar decorative name={thread.from.name} size="xs">
      <AvatarFallback />
    </Avatar>
    <Text size="sm" weight="medium">
      {thread.from.name}
    </Text>
    <Text color="muted" size="sm">
      {thread.ago}
    </Text>
  </div>
);

/** Open in Gmail. */
const OpenIn = ({ href, app }: { href: string; app: string }) => {
  const { t } = useLingui();
  return (
    <Button asChild size="sm" variant="outline">
      <a href={href} rel="noopener noreferrer" target="_blank">
        {t`Open in ${app}`}
        <Icon icon={ArrowUpRightIcon} />
      </a>
    </Button>
  );
};

/** Gmail, compact: the subject, who wrote and when. */
const MailCompact = ({ thread }: { thread: MailThread }) => (
  <div {...stylex.props(styles.peek)}>
    <HoverCardTitle>{thread.subject}</HoverCardTitle>
    <Sender thread={thread} />
  </div>
);

/** Gmail, a reading preview: the last message's lines, its people, its files, and the way in. */
const MailReading = ({ thread }: { thread: MailThread }) => {
  const { t } = useLingui();
  const { count } = thread;
  return (
    <div {...stylex.props(styles.peek)}>
      <Sender thread={thread} />
      <HoverCardTitle>{thread.subject}</HoverCardTitle>
      <HoverCardDescription>{thread.excerpt}</HoverCardDescription>
      <div {...stylex.props(styles.row)}>
        {thread.attachments.map((name) => (
          <Pill key={name} lead={{ icon: PaperclipIcon }}>
            {name}
          </Pill>
        ))}
      </div>
      <div {...stylex.props(styles.row)}>
        <AvatarGroup
          aria-label={t`In this thread`}
          items={thread.people.map((name) => ({ name }))}
          size="xs"
        />
        <Text color="muted" size="sm">
          {t`${count} messages`}
        </Text>
      </div>
      <div {...stylex.props(styles.row)}>
        <OpenIn app="Gmail" href={thread.href} />
      </div>
    </div>
  );
};

/** Gmail, the thread as a timeline: each message, who and when, its gist. */
const MailTimeline = ({ thread }: { thread: MailThread }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.peek)}>
      <HoverCardTitle>{thread.subject}</HoverCardTitle>
      <ItemGroup aria-label={t`In this thread`}>
        {thread.messages.map((message) => (
          <Item key={`${message.from}:${message.at}`} size="xs">
            <ItemMedia>
              <Avatar decorative name={message.from} size="xs">
                <AvatarFallback />
              </Avatar>
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {message.from} · {message.at}
              </ItemTitle>
              <ItemDescription>{message.excerpt}</ItemDescription>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
};

/** Gmail, Grasp's one line on why it matters first, then the thread compact. */
const MailWhy = ({ thread }: { thread: MailThread }) => (
  <div {...stylex.props(styles.peek)}>
    <div {...stylex.props(styles.who)}>
      <Icon icon={SparklesIcon} />
      <Text size="sm" weight="medium">
        {thread.why}
      </Text>
    </div>
    <MailCompact thread={thread} />
    <OpenIn app="Gmail" href={thread.href} />
  </div>
);

/** Gmail, connected but the thread not in the Brain yet: what is known, and that it is coming. */
const MailSyncing = ({ thread }: { thread: MailThread }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.peek)}>
      <div {...stylex.props(styles.row)}>
        <Badge loading>
          {t({ message: "Syncing", context: "Gmail's sync is still reading" })}
        </Badge>
      </div>
      <HoverCardTitle>{thread.subject}</HoverCardTitle>
      <Sender thread={thread} />
      <HoverCardDescription>
        {t`Gmail is still being read into your Brain. The message itself shows here once it is in.`}
      </HoverCardDescription>
    </div>
  );
};

/** Gmail not connected: what it would show, and the way to connect it. */
const MailNotConnected = () => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.peek)}>
      <HoverCardTitle>{t`Gmail isn't connected`}</HoverCardTitle>
      <HoverCardDescription>
        {t`Connect Gmail and this shows the thread itself: who wrote, the last message and its files.`}
      </HoverCardDescription>
      <div {...stylex.props(styles.row)}>
        <Button asChild size="sm">
          <a href="/connectors">{t`Connect Gmail`}</a>
        </Button>
      </div>
    </div>
  );
};

/** Basis 2: hover cards that show context. */
export const HoversSection = ({
  day,
  meeting,
}: {
  day: BasisDay;
  meeting: LabDay["meeting"];
}) => {
  const { t } = useLingui();
  const { thread, note, record } = day;
  return (
    <Section
      about={t`A source's hover card shows what it holds. Gmail in its three states and four layouts; Calendar, Granola and Attio smaller. Each shown open, then live.`}
      id="basis-source-hovers"
      title={t`2. Hover cards with context`}
    >
      <Cell letter="A" note={t`Gmail, connected: a reading preview.`}>
        <Shown href={thread.href} trigger={gmailPill(thread)}>
          <MailReading thread={thread} />
        </Shown>
      </Cell>
      <Cell letter="B" note={t`Gmail, connected but not synced yet.`}>
        <Shown href={thread.href} trigger={gmailPill(thread)}>
          <MailSyncing thread={thread} />
        </Shown>
      </Cell>
      <Cell
        letter="C"
        note={t`Gmail, not connected: what you'd see, and the way to connect.`}
      >
        <Shown href="/connectors" trigger={gmailPill(thread)}>
          <MailNotConnected />
        </Shown>
      </Cell>
      <Cell letter="D" note={t`Gmail, compact: subject, sender, when.`}>
        <Shown href={thread.href} trigger={gmailPill(thread)}>
          <MailCompact thread={thread} />
        </Shown>
      </Cell>
      <Cell letter="E" note={t`Gmail, the thread as a timeline.`}>
        <Shown href={thread.href} trigger={gmailPill(thread)}>
          <MailTimeline thread={thread} />
        </Shown>
      </Cell>
      <Cell
        letter="F"
        note={t`Gmail, with Grasp's line on why it matters on top.`}
      >
        <Shown href={thread.href} trigger={gmailPill(thread)}>
          <MailWhy thread={thread} />
        </Shown>
      </Cell>
      <Cell letter="G" note={t`Google Calendar: the event in its day.`}>
        <Shown
          href={meeting.calendarHref}
          trigger={
            <Pill
              lead={{ logo: GoogleCalendarLogo, name: "Google Calendar" }}
              tone="info"
            >
              {meeting.time}
            </Pill>
          }
        >
          <ItemGroup aria-label={meeting.title}>
            {meeting.day.map((event) => (
              <Item
                key={event.time}
                size="xs"
                variant={event.current === true ? "muted" : "default"}
              >
                <ItemMedia>
                  <Text as="span" color="muted" size="sm">
                    {event.time}
                  </Text>
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{event.title}</ItemTitle>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        </Shown>
      </Cell>
      <Cell letter="H" note={t`Granola: the note, its date, its key points.`}>
        <Shown
          href={note.href}
          trigger={
            <Pill lead={{ logo: GranolaLogo, name: "Granola" }} tone="success">
              {note.title}
            </Pill>
          }
        >
          <div {...stylex.props(styles.peek)}>
            <HoverCardTitle>{note.title}</HoverCardTitle>
            <Text color="muted" size="sm">
              {note.at}
            </Text>
            <ul {...stylex.props(styles.points)}>
              {note.points.map((point) => (
                <li key={point}>
                  <Text size="sm">{point}</Text>
                </li>
              ))}
            </ul>
          </div>
        </Shown>
      </Cell>
      <Cell
        letter="I"
        note={t`Attio: the record, its stage, value, owner and last activity.`}
      >
        <Shown
          href={record.href}
          trigger={
            <Pill lead={{ logo: AttioLogo, name: "Attio" }}>{record.name}</Pill>
          }
        >
          <div {...stylex.props(styles.peek)}>
            <HoverCardTitle>{record.name}</HoverCardTitle>
            <KeyValueList
              items={[
                { id: "stage", label: t`Stage`, value: record.stage },
                { id: "value", label: t`Value`, value: record.value },
                { id: "owner", label: t`Owner`, value: record.owner },
                { id: "last", label: t`Last activity`, value: record.last },
              ]}
              orientation="horizontal"
            />
          </div>
        </Shown>
      </Cell>
    </Section>
  );
};
