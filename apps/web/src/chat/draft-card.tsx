import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import { Text } from "@grasp-os/ui/components/text";
import {
  CalendarIcon,
  ClockIcon,
  Icon,
  ListChecksIcon,
  MailIcon,
  MapPinIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { formatDay } from "../format.ts";
import {
  DetailsPanel,
  DetailsToggle,
  EndsAt,
  nameOf,
  WarningLine,
  SummaryList,
} from "./approval-parts.tsx";
import type { CallDecision, CardCall } from "./approval-parts.tsx";
import { FailureLine } from "./failure-line.tsx";
import type { EventTime, HeldDraft } from "./held-drafts.ts";

// A held call shown as the thing it makes, the look of Ruben's drafts
// (Grasp UI's EmailDraft, EventDraft and TaskDraft): one shell for the
// three kinds, its kind's mark and name or title at its head, what it
// holds in the middle, and Decline and Details at the foot's start with
// the action that makes it (Send, Create event, Add task) at its end,
// quietly beside it when it ends unanswered, as a row says it.
// Each value is the input's own, read only: editing in place waits until
// core takes a held call's input changed (each value is drawn by one part
// here, so a field can take its place). What the draft has no place for
// stands under it by the tool's own labels (`CardCall.summary`).

const styles = stylex.create({
  card: { maxWidth: size.confirmationWidth, width: "100%" },
  // In a card of several, a draft is one of its rows, as wide as the card.
  row: { listStyleType: "none" },
  frame: { display: "grid", gap: space["3"], padding: space["4"] },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  mark: { display: "flex", flexShrink: 0, color: colors.mutedForeground },
  // The email's addressee rows: a quiet name beside what it holds, the
  // names in one column, a hairline under them.
  fields: {
    display: "grid",
    gridTemplateColumns: "max-content minmax(0, 1fr)",
    alignItems: "baseline",
    columnGap: space["3"],
    rowGap: space["2"],
    margin: 0,
    paddingBlockEnd: space["3"],
    borderBlockEndWidth: 1,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  field: { display: "contents" },
  name: { margin: 0, color: colors.mutedForeground },
  value: {
    margin: 0,
    minWidth: 0,
    color: colors.foreground,
    overflowWrap: "anywhere",
    hyphens: "none",
  },
  people: { display: "flex", flexWrap: "wrap", gap: space["1"] },
  // A recipient as a label's chip, a pill (Badge's secondary label, which
  // keeps to one line and cuts it): whole, its lines broken anywhere and
  // its corners rounded as a status Badge's, so an address always shows
  // to its end.
  person: {
    boxSizing: "border-box",
    maxWidth: "100%",
    paddingInline: space.badgeLabelPadding,
    paddingBlock: `calc((${size.badgeLabelHeight} - ${font.textSmLine}) / 2)`,
    borderRadius: `calc(${size.badgeLabelHeight} / 2)`,
    backgroundColor: colors.badgeSecondary,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  // A message, a note: its own lines, whole.
  text: {
    margin: 0,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    hyphens: "none",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  // An event's or a task's lines: a quiet mark beside each.
  // In two columns, so a line without a mark (notes) starts under the words.
  lines: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "baseline",
    columnGap: space["2"],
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
    alignSelf: "center",
    color: colors.mutedForeground,
  },
  // Decline and Details at the start, the action at the end, on every
  // line the foot wraps to.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
    paddingBlockStart: space["3"],
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  start: { marginInlineEnd: "auto" },
});

/**
 * An event's time, as the page's language writes it: its day, its year
 * too (the value most easily wrong), then from and to, each in UTC, the
 * frame its wall-clock times are in (held-drafts.ts). A time that names
 * seconds is written as the input writes it, so none of it is left out,
 * and each time is followed by the offset it carries. All day, its days
 * alone, its end day the input's own.
 */
const whenOf = (from: EventTime, to: EventTime, allDay: boolean): string => {
  const day = new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const clock = new Intl.DateTimeFormat(i18n.locale, {
    timeStyle: "short",
    timeZone: "UTC",
  });
  const time = ({ at, written, offset }: EventTime): string =>
    [written ?? clock.format(at), offset]
      .filter((part) => part !== undefined)
      .join(" ");
  const sameDay =
    from.at.toISOString().slice(0, 10) === to.at.toISOString().slice(0, 10);
  if (allDay) {
    return sameDay
      ? day.format(from.at)
      : `${day.format(from.at)} → ${day.format(to.at)}`;
  }
  return sameDay
    ? `${day.format(from.at)} · ${time(from)} → ${time(to)}`
    : `${day.format(from.at)} ${time(from)} → ${day.format(to.at)} ${time(to)}`;
};

/**
 * One of an event's or a task's lines, its mark beside it: named by
 * `label` where its words alone don't say what they are (a place), else
 * hidden from a screen reader.
 */
const Line = ({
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
    <span>{children}</span>
  </li>
);

/** One of the email's addressee rows: its name, and each address as a person's chip. */
const People = ({ name, people }: { name: string; people: string[] }) =>
  people.length === 0 ? null : (
    <div {...stylex.props(styles.field)}>
      <dt {...stylex.props(styles.name)}>{name}</dt>
      <dd {...stylex.props(styles.value, styles.people)}>
        {people.map((person, index) => (
          // By place: an address may stand twice.
          <span key={index} {...stylex.props(styles.person)}>
            {person}
          </span>
        ))}
      </dd>
    </div>
  );

/** What the draft holds, by its kind. */
const Body = ({ draft }: { draft: HeldDraft }) => {
  const { t } = useLingui();
  if (draft.kind === "email") {
    return (
      <>
        <dl {...stylex.props(styles.fields)}>
          <People
            name={t({ message: "To", context: "an email's field" })}
            people={draft.to}
          />
          <People
            name={t({ message: "Cc", context: "an email's field" })}
            people={draft.cc}
          />
          <People
            name={t({ message: "Bcc", context: "an email's field" })}
            people={draft.bcc}
          />
          <div {...stylex.props(styles.field)}>
            <dt {...stylex.props(styles.name)}>
              {t({ message: "Subject", context: "an email's field" })}
            </dt>
            <dd {...stylex.props(styles.value)}>{draft.subject}</dd>
          </div>
        </dl>
        <p {...stylex.props(styles.text)}>{draft.body}</p>
      </>
    );
  }
  if (draft.kind === "event") {
    const zone = draft.timeZone;
    return (
      <ul {...stylex.props(styles.lines)}>
        <Line icon={ClockIcon}>
          {whenOf(draft.start, draft.end, draft.allDay)}
          {zone === undefined ? null : (
            <Text as="span" color="muted" size="sm">
              {" "}
              <Trans>Time zone: {zone}</Trans>
            </Text>
          )}
        </Line>
        {draft.attendees.length === 0 ? null : (
          <Line
            icon={UsersIcon}
            label={t({ message: "Invited", context: "an event's guests" })}
          >
            <span {...stylex.props(styles.people)}>
              {draft.attendees.map((person, index) => (
                // By place: an address may stand twice.
                <span key={index} {...stylex.props(styles.person)}>
                  {person}
                </span>
              ))}
            </span>
          </Line>
        )}
        {draft.location === undefined ? null : (
          <Line
            icon={MapPinIcon}
            label={t({ message: "Where", context: "an event's place" })}
          >
            {draft.location}
          </Line>
        )}
        {draft.notes === undefined ? null : (
          <li {...stylex.props(styles.line)}>
            <span />
            <span {...stylex.props(styles.text)}>{draft.notes}</span>
          </li>
        )}
      </ul>
    );
  }
  // A time it names is shown as written, beside its day.
  const due =
    draft.due === undefined
      ? undefined
      : [formatDay(draft.due.day), draft.due.time]
          .filter((part) => part !== undefined)
          .join(" ");
  return draft.due === undefined && draft.notes === undefined ? null : (
    <ul {...stylex.props(styles.lines)}>
      {due === undefined ? null : (
        <Line icon={CalendarIcon}>
          <Trans>Due {due}</Trans>
        </Line>
      )}
      {draft.notes === undefined ? null : (
        <li {...stylex.props(styles.line)}>
          <span />
          <span {...stylex.props(styles.text)}>{draft.notes}</span>
        </li>
      )}
    </ul>
  );
};

/** A draft's mark, its head's words and the words of the action that makes it. */
const useKind = (draft: HeldDraft) => {
  const { t } = useLingui();
  if (draft.kind === "email") {
    return { icon: MailIcon, head: t`Email`, make: t`Send` };
  }
  if (draft.kind === "event") {
    return { icon: CalendarIcon, head: draft.title, make: t`Create event` };
  }
  return { icon: ListChecksIcon, head: draft.title, make: t`Add task` };
};

/**
 * A waiting call as the thing it makes: alone on a card of its own, or
 * one row of a card of several (`alone` false). While the chat's answers
 * pause (`pausedBy`, the line that says so), neither answer can be pressed.
 */
export const DraftView = ({
  call,
  draft,
  onDecide,
  alone,
  pausedBy,
}: {
  call: CardCall;
  draft: HeldDraft;
  onDecide: (decisions: CallDecision[]) => void;
  alone: boolean;
  pausedBy: string | undefined;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const { icon, head, make } = useKind(draft);
  const what = nameOf(call);
  const paused = pausedBy !== undefined;
  const frame = (
    <div {...stylex.props(styles.frame)}>
      <p {...stylex.props(styles.head)}>
        <span aria-hidden="true" {...stylex.props(styles.mark)}>
          <Icon icon={icon} />
        </span>
        {head}
      </p>
      <Body draft={draft} />
      {call.summary === undefined ? null : (
        <SummaryList summary={call.summary} />
      )}
      {call.warning === undefined ? null : (
        <WarningLine warning={call.warning} />
      )}
      <FailureLine>{call.failure}</FailureLine>
      {open ? <DetailsPanel call={call} id={detailsId} values={false} /> : null}
      <div {...stylex.props(styles.foot)}>
        <Button
          aria-describedby={pausedBy}
          aria-label={t`Decline: ${what}`}
          disabled={paused}
          focusableWhenDisabled={paused}
          onClick={() => {
            if (!paused) {
              onDecide([{ id: call.id, approve: false }]);
            }
          }}
          size="sm"
          variant="ghost"
        >
          {t`Decline`}
        </Button>
        <DetailsToggle
          controls={detailsId}
          more={call.summary?.more ?? 0}
          name={what}
          onToggle={() => {
            setOpen(!open);
          }}
          open={open}
          style={styles.start}
        />
        {call.endsAt === undefined ? null : (
          <Text as="span" color="muted" size="sm">
            <EndsAt at={call.endsAt} />
          </Text>
        )}
        <Button
          aria-describedby={pausedBy}
          aria-label={t`${make}: ${what}`}
          disabled={paused}
          focusableWhenDisabled={paused}
          onClick={() => {
            if (!paused) {
              onDecide([{ id: call.id, approve: true }]);
            }
          }}
          size="sm"
          variant="success"
        >
          {make}
        </Button>
      </div>
    </div>
  );
  return alone ? (
    <Card padding="none" style={styles.card}>
      {frame}
    </Card>
  ) : (
    <li {...stylex.props(styles.row)}>{frame}</li>
  );
};
