import { Button } from "@grasp-os/ui/components/button";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import type { Note, NoteRef } from "../brain.ts";
import { NoteSection } from "./note-layout.tsx";

// The facts column of a note's page: what the note is, as short facts
// each under a quiet name, and the sources it rests on. Every fact is
// open; none hides behind a fold. A long list of sources shows its first
// few and the rest on request.

/** How many sources show before the rest wait for a press. */
const SOURCES_SHOWN = 5;

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    margin: 0,
  },
  fact: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
  },
  name: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  value: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["1"],
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    overflowWrap: "break-word",
  },
  more: { alignSelf: "flex-start" },
  sources: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
});

/** One fact: its quiet name, and what it says. */
export interface NoteFact {
  name: string;
  value: ReactNode;
}

/** Links to notes as one line, in the order given, each to its page. */
export const NoteLinks = ({ refs }: { refs: readonly NoteRef[] }) => (
  <span>
    {refs.map((ref, index) => (
      <Fragment key={`${ref.to ?? ref.label}-${index}`}>
        {index > 0 ? ", " : null}
        {ref.to === undefined ? (
          ref.label
        ) : (
          <TextLink asChild>
            <Link params={{ noteId: ref.to }} to="/brain/$noteId">
              {ref.label}
            </Link>
          </TextLink>
        )}
      </Fragment>
    ))}
  </span>
);

/** One fact in the list: its name over its value. */
export const FactRow = ({ name, value }: NoteFact) => (
  <div {...stylex.props(styles.fact)}>
    <dt {...stylex.props(styles.name)}>{name}</dt>
    <dd {...stylex.props(styles.value)}>{value}</dd>
  </div>
);

/**
 * The note's facts, under the heading Facts, and after them any fact that
 * decides for itself whether it shows (`children`, each a FactRow).
 */
export const Facts = ({
  facts,
  children,
}: {
  facts: readonly NoteFact[];
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <NoteSection title={t({ message: "Facts", context: "a note's facts" })}>
      <dl {...stylex.props(styles.list)}>
        {facts.map((fact) => (
          <FactRow key={fact.name} name={fact.name} value={fact.value} />
        ))}
        {children}
      </dl>
    </NoteSection>
  );
};

/** The sources the note rests on, as the brain names them, each to its page; none when it names none. */
export const Sources = ({ note }: { note: Note }) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  // The brain names this group of a note's links with the same words (brain.ts `finished`).
  const sourcesTitle = t`Sources`;
  const refs = note.linked.find(({ title }) => title === sourcesTitle)?.refs;
  if (refs === undefined || refs.length === 0) {
    return null;
  }
  const shown = all ? refs : refs.slice(0, SOURCES_SHOWN);
  const more = refs.length - shown.length;
  return (
    <NoteSection count={refs.length} title={sourcesTitle}>
      <ul {...stylex.props(styles.sources)}>
        {shown.map((ref) => (
          <li key={ref.to ?? ref.label}>
            <NoteLinks refs={[ref]} />
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <Button
          onClick={() => {
            setAll(true);
          }}
          size="sm"
          style={styles.more}
          variant="ghost"
        >
          {t({
            message: plural(more, { one: "Show # more", other: "Show # more" }),
            comment: "Shows the rest of a note's sources",
          })}
        </Button>
      ) : null}
    </NoteSection>
  );
};
