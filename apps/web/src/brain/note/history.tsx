import { Button } from "@grasp-os/ui/components/button";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { formatDay } from "../../format.ts";
import { given } from "../brain.ts";
import type { Note, NoteEvent } from "../brain.ts";
import { NoteSection } from "./note-layout.tsx";

// A note's history, open at the foot of its text: what has not happened
// yet first, then each fact as it came in, newest first. A long history
// shows its latest moments and the rest on request. A moment that came
// with statements counts them; the statements stand on the page itself.

/** How many of the latest moments show at first; a history only a couple longer shows whole. */
const SHOWN = 5;

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  moment: {
    display: "grid",
    gridTemplateColumns: `calc(1.75 * ${space["16"]}) minmax(0, 1fr)`,
    columnGap: space["4"],
    paddingBlock: space["3"],
    borderTopWidth: { default: size.hairline, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  more: { alignSelf: "flex-start" },
  day: { color: colors.mutedForeground },
  what: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
    color: colors.foreground,
    overflowWrap: "break-word",
  },
  detail: { color: colors.mutedForeground },
});

/** What happened, as a link to the note it happened in where it has one. */
const Title = ({ moment }: { moment: NoteEvent }) =>
  moment.to === undefined ? (
    <span>{moment.title}</span>
  ) : (
    <span>
      <TextLink asChild>
        <Link params={{ noteId: moment.to }} to="/brain/$noteId">
          {moment.title}
        </Link>
      </TextLink>
    </span>
  );

const Moment = ({ moment }: { moment: NoteEvent }) => {
  const { t } = useLingui();
  const statements = moment.quotes.length;
  const detail = [
    statements > 0
      ? t`${plural(statements, { one: "# statement", other: "# statements" })}`
      : undefined,
    moment.detail,
  ]
    .filter(given)
    .join(" · ");
  return (
    <li {...stylex.props(styles.moment)}>
      <span {...stylex.props(styles.day)}>{formatDay(moment.date)}</span>
      <span {...stylex.props(styles.what)}>
        <Title moment={moment} />
        {detail === "" ? null : (
          <span {...stylex.props(styles.detail)}>{detail}</span>
        )}
      </span>
    </li>
  );
};

/** The note's history; none for a note with nothing in it yet. */
export const History = ({
  note,
}: {
  note: Pick<Note, "timeline" | "open">;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const newest = note.timeline.toReversed();
  if (newest.length === 0 && note.open.length === 0) {
    return null;
  }
  const shown =
    all || newest.length <= SHOWN + 2 ? newest : newest.slice(0, SHOWN);
  const earlier = newest.length - shown.length;
  return (
    // No count while nothing has happened yet, only what is still to come.
    <NoteSection
      count={newest.length > 0 ? newest.length : undefined}
      title={t`History`}
    >
      <ul {...stylex.props(styles.list)}>
        {note.open.map((item) => (
          <li key={item} {...stylex.props(styles.moment)}>
            <span {...stylex.props(styles.day)}>
              {t({
                message: "Not yet",
                context:
                  "in a note's history: something that has not happened yet",
              })}
            </span>
            <span {...stylex.props(styles.what, styles.detail)}>{item}</span>
          </li>
        ))}
        {shown.map((moment, index) => (
          <Moment key={`${moment.date}-${index}`} moment={moment} />
        ))}
      </ul>
      {earlier > 0 ? (
        <Button
          onClick={() => {
            setAll(true);
          }}
          size="sm"
          style={styles.more}
          variant="ghost"
        >
          {t({
            message: plural(earlier, {
              one: "Show # earlier",
              other: "Show # earlier",
            }),
            comment: "Shows the older moments of a note's history",
          })}
        </Button>
      ) : null}
    </NoteSection>
  );
};
