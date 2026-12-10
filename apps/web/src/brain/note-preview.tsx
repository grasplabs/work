import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { TEAM_FOLDER } from "./brain-atlas.ts";
import type { Atlas } from "./brain-atlas.ts";
import { kindLabel } from "./brain.ts";
import type { Note } from "./brain.ts";
import { Mark, StateLine } from "./region-marks.tsx";

// The chosen note of a region, in a fixed place under the plate: what it
// is and where it belongs, its state, what it says in a sentence, the
// questions still open about it, where it links to in other regions, and
// the way to its own page, at its top. Before a note is chosen it says how to choose
// one, so the place it stands in never moves. A note newly chosen is said
// once, politely, to a screen reader: its link has focus, and this says
// where the rest of it is. The way to its own page is Enter on its link,
// or "Open the note", one Shift-Tab back from it (only one note link is in
// the Tab order).

const styles = stylex.create({
  preview: { display: "flex", flexDirection: "column", gap: space["3"] },
  questions: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  question: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: radius.md,
    backgroundColor: colors.warningSubtle,
  },
  linked: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // What it is, and the way to its own page beside it: in reach however long the preview runs.
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
});

/** The board's own two questions, which no note holds, in the words the vision's page asks them. */
const useBoardQuestion = (): ((id: string) => string | undefined) => {
  const { t } = useLingui();
  return (id) => {
    if (id === "vision:budget") {
      return t`Monthly budget for AI`;
    }
    return id === "vision:approval" ? t`Who approves a new tool` : undefined;
  };
};

const Preview = ({
  note,
  atlas,
  notes,
  elsewhere,
}: {
  note: Note | undefined;
  atlas: Atlas;
  notes: ReadonlyMap<string, Note>;
  /** The notes in other regions it links to. */
  elsewhere: string[];
}) => {
  const { t, i18n } = useLingui();
  const boardQuestion = useBoardQuestion();
  if (note === undefined) {
    return (
      <Card padding="default" variant="outline">
        <Text color="muted" size="sm">
          <Trans>Choose anything in this region to see it here.</Trans>
        </Text>
      </Card>
    );
  }
  // The questions still open about it: about the note itself, or, for a team or the vision, counted under it.
  const questions = atlas.open.filter(
    (question) =>
      question.subjects.includes(note.id) ||
      ((note.kind === "team" || note.kind === "vision") &&
        question.holder === note.id)
  );
  // A piece of work as its region places it, in its team's folder (`AtlasRegion.notes`).
  const team =
    note.kind === "candidate" &&
    note.path[0] === TEAM_FOLDER &&
    note.path[1] !== undefined
      ? notes.get(note.path[1])
      : undefined;
  const regionOf = (id: string) =>
    atlas.regions.find((region) => region.id === atlas.home.get(id))?.name;
  return (
    <Card asChild padding="default">
      <section aria-label={t`The note chosen`}>
        <div {...stylex.props(styles.preview)}>
          <div {...stylex.props(styles.head)}>
            <Text color="muted" size="xs">
              {i18n._(kindLabel[note.kind])}
              {team === undefined ? null : ` · ${team.title}`}
            </Text>
            <Button asChild size="sm" variant="outline">
              <Link params={{ noteId: note.id }} to="/brain/$noteId">
                <Trans>Open the note</Trans>
              </Link>
            </Button>
          </div>
          <Heading level={2} size="sm">
            {note.title}
          </Heading>
          {note.kind === "source" || note.kind === "channel" ? null : (
            <Text size="sm">
              <StateLine note={note} />
            </Text>
          )}
          {note.summary === "" ? null : <Text size="sm">{note.summary}</Text>}
          {questions.length === 0 ? null : (
            <ul
              aria-label={t`Questions still open`}
              {...stylex.props(styles.questions)}
            >
              {questions.map((question) => (
                <li key={question.id} {...stylex.props(styles.question)}>
                  <Mark state="open" />
                  <Text size="sm">
                    {boardQuestion(question.id) ??
                      notes.get(question.noteId)?.title ??
                      ""}
                  </Text>
                </li>
              ))}
            </ul>
          )}
          {elsewhere.length === 0 ? null : (
            <ul
              aria-label={t`Linked in other regions`}
              {...stylex.props(styles.linked)}
            >
              {elsewhere.map((id) => {
                const name = notes.get(id)?.title ?? id;
                const region = regionOf(id) ?? "";
                return (
                  <li key={id}>
                    <Text size="sm">{t`Linked to ${name}, in ${region}`}</Text>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </Card>
  );
};

/**
 * Said to a screen reader when the note chosen changes; always there, so a change is heard. Empty
 * while the note is the one the page opened with: its link's focus says that one already.
 */
const Said = ({ note }: { note: Note | undefined }) => {
  const { t } = useLingui();
  const [shown, setShown] = useState(note?.id);
  const [changed, setChanged] = useState(false);
  if (note?.id !== shown) {
    setShown(note?.id);
    setChanged(true);
  }
  const title = note?.title ?? "";
  return (
    <p aria-live="polite" {...stylex.props(visuallyHidden)}>
      {changed && note !== undefined ? t`In the preview: ${title}` : ""}
    </p>
  );
};

/** The note chosen, under the plate, as its region places it; and what it is said as. */
export const NotePreview = (props: {
  note: Note | undefined;
  atlas: Atlas;
  notes: ReadonlyMap<string, Note>;
  elsewhere: string[];
}) => (
  <>
    <Said note={props.note} />
    <Preview {...props} />
  </>
);
