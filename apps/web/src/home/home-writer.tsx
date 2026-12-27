import type {
  HomePrepared,
  HomeWriter,
} from "@grasp-os/shared/home-preferences";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { SoulHead } from "../souls/soul-head.tsx";
import { isStillIn, useDoubts, useFactNotes } from "../teammates/fact-notes.ts";
import { layout } from "./home-mail-styles.ts";

// A reply on Home that one of the person's own Souls wrote: who, over it,
// and what to look at before it goes out, under it, in the words of the
// Soul's own desk.

const styles = stylex.create({
  row: { gap: space["2"], paddingBlock: space["2"] },
  notes: { gap: space["1"], paddingBlockStart: space["2"] },
});

/** Who wrote the reply under it; a press opens its page, where it is taught. */
export const WrittenBy = ({
  writer: { teammateId, name, hue, shape },
}: {
  writer: HomeWriter;
}) => (
  <div {...stylex.props(layout.row, layout.edge, styles.row)}>
    <SoulHead look={{ hue, shape }} size="sm" />
    <Text size="sm">
      <TextLink asChild variant="plain">
        <Link search={{ item: teammateId }} to="/teammates">
          <Trans>Written by {name}</Trans>
        </Link>
      </TextLink>
    </Text>
  </div>
);

/**
 * What to check in `text`, a reply as it stands since it was `written`. That
 * it says something was done stays: a rewrite can say the same in other words.
 */
const notesIn = (
  { notes }: HomeWriter,
  written: HomePrepared["reply"],
  text: string
): HomeWriter["notes"] =>
  notes.filter(
    (note) => note.why === "done" || isStillIn(text, written ?? "", note)
  );

/** Whether a reply a Soul wrote, as it stands now, has something open or to check: what its folded lines say. */
export const isToCheck = (
  { ask, reply, writer }: HomePrepared,
  text: string
): boolean =>
  writer !== undefined &&
  (ask !== null ||
    writer.reasons.length > 0 ||
    notesIn(writer, reply, text).length > 0);

/** What there is to check, a line for each. */
export const WriterNotes = ({
  writer,
  written,
  text,
}: {
  writer: HomeWriter;
  written: HomePrepared["reply"];
  text: string;
}) => {
  const { name, reasons } = writer;
  const facts = useFactNotes(notesIn(writer, written, text), name);
  const doubts = useDoubts();
  const lines = [...facts, ...reasons.map((reason) => doubts[reason])];
  return lines.length === 0 ? null : (
    <div {...stylex.props(layout.stack, layout.edge, styles.notes)}>
      {lines.map((line) => (
        <Text as="p" key={line} size="sm">
          {line}
        </Text>
      ))}
    </div>
  );
};
