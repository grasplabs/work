import type { Workspace } from "@grasp-os/shared/brain";
import { Button } from "@grasp-os/ui/components/button";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { given, statementWords } from "../brain.ts";
import type { Note, NoteQuote } from "../brain.ts";
import { NoteSection } from "./note-layout.tsx";
import { kindWord } from "./note-props.ts";

// The other notes that mention this one, each with the sentence in which
// it does (finding N12 of the redesign): a statement that names this note
// without being about it, shown under the note it is about, its piece of
// work, else the source it came from. Only statements core ties to their
// source mention anything (brain.ts `finished`). A note many others
// mention shows the first few and the rest on request.

/** How many mentioning notes show at first. */
const SHOWN = 4;

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    paddingBlock: space["3"],
    borderTopWidth: { default: size.hairline, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  title: { fontWeight: font.weightMedium, color: colors.foreground },
  sentence: { color: colors.mutedForeground, overflowWrap: "break-word" },
  more: { alignSelf: "flex-start" },
});

/** One note that mentions this one: the note, and the sentences of it that do. */
interface Mentioning {
  note: Note;
  quotes: NoteQuote[];
}

/** The notes that mention `note`, each with its sentences, in the order they were said. */
const mentioningOf = (
  note: Note,
  workspace: Workspace,
  byId: ReadonlyMap<string, Note>
): Mentioning[] => {
  const found = new Map<string, Mentioning>();
  for (const quote of note.mentions) {
    const statement = workspace.statements.find(
      ({ id }) => id === quote.statementId
    );
    const on = [statement?.candidateId, quote.sourceId]
      .filter(given)
      .map((id) => byId.get(id))
      .find((each) => each !== undefined && each.id !== note.id);
    if (on === undefined) {
      continue;
    }
    const held = found.get(on.id) ?? { note: on, quotes: [] };
    held.quotes.push(quote);
    found.set(on.id, held);
  }
  return [...found.values()];
};

/** "Mentioned by": the notes that mention this one, with the sentence; none when no note does. */
export const MentionedBy = ({
  note,
  workspace,
  byId,
}: {
  note: Note;
  workspace: Workspace;
  byId: ReadonlyMap<string, Note>;
}) => {
  const { t, i18n } = useLingui();
  const [all, setAll] = useState(false);
  const mentioning = mentioningOf(note, workspace, byId);
  if (mentioning.length === 0) {
    return null;
  }
  const shown = all ? mentioning : mentioning.slice(0, SHOWN);
  const more = mentioning.length - shown.length;
  return (
    <NoteSection count={mentioning.length} title={t`Mentioned by`}>
      <ul {...stylex.props(styles.list)}>
        {shown.map(({ note: on, quotes }) => {
          const [first] = quotes;
          const others = quotes.length - 1;
          const kind = i18n._(kindWord(on.kind));
          // A team's claim in plain words, anyone's own in quotation marks.
          const sentence =
            first === undefined
              ? ""
              : statementWords(first.statementId, first.text);
          return (
            <li key={on.id} {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.title)}>
                <TextLink asChild variant="plain">
                  <Link params={{ noteId: on.id }} to="/brain/$noteId">
                    {on.title}
                  </Link>
                </TextLink>
              </span>
              <span {...stylex.props(styles.sentence)}>
                {others > 0
                  ? t({
                      message: plural(others, {
                        one: `${kind} · ${sentence} And # more sentence.`,
                        other: `${kind} · ${sentence} And # more sentences.`,
                      }),
                      comment:
                        "A note that mentions this one: its kind, the first sentence that does, and how many more do",
                    })
                  : `${kind} · ${sentence}`}
              </span>
            </li>
          );
        })}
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
            comment: "Shows the rest of the notes that mention this one",
          })}
        </Button>
      ) : null}
    </NoteSection>
  );
};
