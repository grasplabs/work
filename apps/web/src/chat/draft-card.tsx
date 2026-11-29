import { Badge } from "@grasp-os/ui/components/badge";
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
  nameOf,
  PrivateLine,
  SummaryList,
  useFocused,
} from "./approval-parts.tsx";
import type { CallDecision, CardCall } from "./approval-parts.tsx";
import { FailureLine } from "./failure-line.tsx";
import type { HeldDraft } from "./held-drafts.ts";

// A held call shown as the thing it makes, the look of Ruben's drafts
// (Grasp UI's EmailDraft, EventDraft and TaskDraft): one shell for the
// three kinds, its kind's mark and name or title at its head, what it
// holds in the middle, and Decline and Details at the foot's start with
// the action that makes it (Send, Create event, Add task) at its end.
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
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    paddingBlockStart: space["3"],
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  main: { marginInlineStart: "auto" },
});

/** A wall-clock time as the input writes it, in its own frame: never converted. */
const wall = (time: string): Date =>
  new Date(`${time.length === 16 ? `${time}:00` : time}Z`);

/** An event's time, as the page's language writes it: its day, then from and to. */
const whenOf = (start: string, end: string): string => {
  const day = new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const time = new Intl.DateTimeFormat(i18n.locale, {
    timeStyle: "short",
    timeZone: "UTC",
  });
  const from = wall(start);
  const to = wall(end);
  const sameDay = start.slice(0, 10) === end.slice(0, 10);
  return sameDay
    ? `${day.format(from)} · ${time.format(from)} → ${time.format(to)}`
    : `${day.format(from)} ${time.format(from)} → ${day.format(to)} ${time.format(to)}`;
};

/** One of an event's or a task's lines, its mark beside it. */
const Line = ({ icon, children }: { icon: IconData; children: ReactNode }) => (
  <li {...stylex.props(styles.line)}>
    <span aria-hidden="true" {...stylex.props(styles.lineMark)}>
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
          <Badge key={index} variant="secondary">
            {person}
          </Badge>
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
          <People name={t`To`} people={draft.to} />
          <People name={t`Cc`} people={draft.cc} />
          <People name={t`Bcc`} people={draft.bcc} />
          <div {...stylex.props(styles.field)}>
            <dt {...stylex.props(styles.name)}>{t`Subject`}</dt>
            <dd {...stylex.props(styles.value)}>{draft.subject}</dd>
          </div>
        </dl>
        <p {...stylex.props(styles.text)}>{draft.body}</p>
      </>
    );
  }
  if (draft.kind === "event") {
    return (
      <ul {...stylex.props(styles.lines)}>
        <Line icon={ClockIcon}>
          {whenOf(draft.start, draft.end)}
          {draft.timeZone === undefined ? null : (
            <Text as="span" color="muted" size="sm">
              {" "}
              ({draft.timeZone})
            </Text>
          )}
        </Line>
        {draft.location === undefined ? null : (
          <Line icon={MapPinIcon}>{draft.location}</Line>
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
  const due = draft.due === undefined ? undefined : formatDay(draft.due);
  return draft.due === undefined && draft.note === undefined ? null : (
    <ul {...stylex.props(styles.lines)}>
      {due === undefined ? null : (
        <Line icon={CalendarIcon}>
          <Trans>Due {due}</Trans>
        </Line>
      )}
      {draft.note === undefined ? null : (
        <li {...stylex.props(styles.line)}>
          <span />
          <span {...stylex.props(styles.text)}>{draft.note}</span>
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
 * one row of a card of several (`alone` false). Decline takes focus as it
 * comes back after a press core refused (`focus`).
 */
export const DraftView = ({
  call,
  draft,
  onDecide,
  alone,
  focus,
}: {
  call: CardCall;
  draft: HeldDraft;
  onDecide: (decisions: CallDecision[]) => void;
  alone: boolean;
  focus: boolean;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const decline = useFocused<HTMLButtonElement>(focus);
  const { icon, head, make } = useKind(draft);
  const what = nameOf(call);
  const reason = call.state.is === "waiting" ? call.state.reason : undefined;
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
      {call.private ? <PrivateLine /> : null}
      <FailureLine>{reason}</FailureLine>
      {open ? <DetailsPanel call={call} id={detailsId} values={false} /> : null}
      <div {...stylex.props(styles.foot)}>
        <Button
          aria-label={t`Decline: ${what}`}
          onClick={() => {
            onDecide([{ id: call.id, approve: false }]);
          }}
          ref={decline}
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
        />
        <Button
          aria-label={t`${make}: ${what}`}
          onClick={() => {
            onDecide([{ id: call.id, approve: true }]);
          }}
          size="sm"
          style={styles.main}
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
